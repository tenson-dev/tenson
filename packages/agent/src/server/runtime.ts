import { createHash, randomUUID } from "node:crypto";

import {
  chat,
  chatParamsFromRequest,
  readInterruptBinding,
  type Interrupt,
  type ModelMessage,
  resolveResumeRunId,
  resumeServerSentEventsResponse,
  RUN_CANCEL_REASON,
  toServerSentEventsResponse,
  type AnyTextAdapter,
} from "@tanstack/ai";
import { reconstructChat } from "@tanstack/ai-persistence";
import { schema } from "@workspace/db";
import { z } from "zod";

import { deliveryLog, threadLocks, ThreadBusyError } from "./delivery";
import type { AgentMemory } from "./memory";
import { composeMiddleware, meteringMiddleware, type AgentMeter } from "./middleware";
import { createChatPersistence, type StoreOptions, ThreadAccessError } from "./persistence";
import { type AgentAuthContext, type AgentProfile, ToolRegistry } from "./registry";

const identifier = z.string().regex(/^[\w.-]{1,128}$/);
const cancelInput = z.object({ threadId: identifier, runId: identifier });
const { agentRuns: runs } = schema;
const error = (status: number) => new Response(null, { status });

export interface AgentRuntime {
  handle(request: Request, auth: AgentAuthContext, traceId?: string): Promise<Response>;
  close(): Promise<void>;
}
export interface RuntimeOptions extends Omit<StoreOptions, "owner" | "traceId"> {
  profile: AgentProfile;
  memory: AgentMemory;
  adapter: AnyTextAdapter;
  meter?: AgentMeter;
  onError: (cause: unknown) => void;
  onStoreError?: StoreOptions["onError"];
}

export function createAgentRuntime(options: RuntimeOptions): AgentRuntime {
  const { db, redis, prefix, profile, adapter, onStoreError = options.onError } = options;
  const registry = new ToolRegistry(profile);
  const shutdown = new AbortController();
  const tasks = new Set<Promise<void>>();
  const controllers = new Map<string, AbortController>();

  async function handle(request: Request, auth: AgentAuthContext, traceId?: string) {
    const { userId, deptId, apiKeyId } = auth;
    const owner = { userId, deptId, agentId: profile.id, apiKeyId };
    const { persistence, authorize, ensure } = createChatPersistence({
      ...options,
      onError: onStoreError,
      owner,
      traceId,
    });
    const search = new URL(request.url).searchParams;
    // A client may reuse an id after deleting a thread. Do not mix the new run
    // with an unexpired replay log or cancellation marker from the old one.
    const key = (runId: string, startedAt: number) =>
      prefix +
      "stream:" +
      createHash("sha256")
        .update(JSON.stringify([userId, apiKeyId, profile.id, runId, startedAt]))
        .digest("hex");
    const ownedRun = (id: string) => persistence.stores.runs.get(id);
    const offset = request.headers.get("Last-Event-ID") ?? search.get("offset");
    if (offset !== null) {
      const runId = resolveResumeRunId(request);
      if (!runId || !identifier.safeParse(runId).success || !/^(?:-1|\d{1,9})$/.test(offset))
        return error(400);
      const run = await ownedRun(runId);
      if (!run) return error(403);
      return resumeServerSentEventsResponse({
        adapter: deliveryLog(redis, key(runId, run.startedAt), offset),
      });
    }
    if (request.method === "GET") {
      if (!identifier.safeParse(search.get("threadId")).success) return error(400);
      return reconstructChat(persistence, request, { authorize });
    }
    if (search.has("cancel")) {
      const result = cancelInput.safeParse(await request.json().catch(() => null));
      if (!result.success) return error(400);
      const { threadId, runId } = result.data;
      const run = await ownedRun(runId);
      if (run?.threadId !== threadId) return error(403);
      if (run.status === "running") {
        controllers.get(runId)?.abort(RUN_CANCEL_REASON);
        await redis.set(`${key(runId, run.startedAt)}:cancel`, "1", "EX", 330);
      }
      return error(204);
    }
    const params = await chatParamsFromRequest(request);
    const { threadId, runId } = params;
    const message = params.messages.at(-1);
    // Never spread client tools, system prompts, history, run ancestry or execution context.
    if (!identifier.safeParse(threadId).success || !identifier.safeParse(runId).success)
      return error(400);
    const resume = params.resume?.length ? params.resume : undefined;
    const messages: ModelMessage[] = [];
    if (!resume) {
      if (
        message?.role !== "user" ||
        !("content" in message) ||
        typeof message.content !== "string" ||
        !message.content.trim()
      )
        return error(400);
      messages.push({ role: "user", content: message.content, id: message.id ?? randomUUID() });
    }
    const reply = Promise.withResolvers<Response>();
    // Opted-in clients use cancelUrl for Stop. A page refresh only detaches their reader.
    const signal =
      request.headers.get("X-Agent-Delivery") === "durable"
        ? shutdown.signal
        : AbortSignal.any([request.signal, shutdown.signal]);
    const locks = threadLocks(redis, prefix, signal, onStoreError);
    const task = locks
      .withLock(threadId, async (lease) => {
        if (!(await authorize(threadId))) throw new ThreadAccessError();
        const tools = registry.tools(auth);
        let parentRunId: string | undefined;
        if (resume) {
          // Only browser tool receipts can enter this path. Persistence validates
          // the output schema and commits the complete batch under this lease.
          const pending = await persistence.stores.interrupts.listPending(threadId);
          parentRunId = pending[0]?.runId;
          const ids = new Set(resume.map((item) => item.interruptId));
          if (
            ids.size !== resume.length ||
            pending.length !== ids.size ||
            !pending.every((row) => {
              const binding = readInterruptBinding(row.payload as Interrupt);
              return (
                row.runId === parentRunId &&
                ids.has(row.interruptId) &&
                binding?.kind === "client-tool-execution" &&
                tools.some(
                  (tool) =>
                    tool.name === binding.toolName &&
                    !tool.needsApproval &&
                    "__toolSide" in tool &&
                    tool.__toolSide === "client",
                )
              );
            })
          )
            return reply.resolve(error(403));
        }
        const metering = await meteringMiddleware(options.meter, auth, profile.id, traceId);
        if (!metering.middleware) {
          const result = metering.decision;
          reply.resolve(
            new Response(null, {
              status: result.status,
              headers: result.status === 429 ? { "Retry-After": String(result.retryAfter) } : {},
            }),
          );
          return;
        }
        await ensure(threadId);
        const startedAt = Date.now();
        const streamKey = key(runId, startedAt);
        const reserved = await db
          .insert(runs)
          .values({ runId, threadId, traceId, status: "running", startedAt })
          .onConflictDoNothing()
          .returning({ id: runs.runId });
        if (!reserved.length) throw new ThreadBusyError();
        const controller = new AbortController();
        const abort = () => controller.abort(lease.reason);
        lease.addEventListener("abort", abort, { once: true });
        controllers.set(runId, controller);
        const timer = setInterval(() => {
          void redis.exists(`${streamKey}:cancel`).then(
            (cancel) => {
              if (cancel) controller.abort(RUN_CANCEL_REASON);
            },
            () => controller.abort(),
          );
        }, 250);
        try {
          lease.throwIfAborted();
          const finished = Promise.withResolvers<void>();
          const stream = chat({
            adapter,
            threadId,
            runId,
            context: auth,
            abortController: controller,
            messages,
            parentRunId,
            resume,
            systemPrompts: profile.systemPrompts,
            tools,
            middleware: composeMiddleware(
              locks,
              metering.middleware,
              registry,
              auth,
              persistence,
              profile,
              options.memory,
              Boolean(resume),
            ),
            stream: true,
          });
          reply.resolve(
            toServerSentEventsResponse(stream, {
              abortController: controller,
              durability: { adapter: deliveryLog(redis, streamKey, null, finished.resolve) },
            }),
          );
          await finished.promise;
        } finally {
          clearInterval(timer);
          controllers.delete(runId);
          lease.removeEventListener("abort", abort);
          const run = await persistence.stores.runs.get(runId);
          if (run?.status === "running")
            await persistence.stores.runs.update(runId, {
              status: controller.signal.aborted ? "aborted" : "failed",
              finishedAt: Date.now(),
            });
        }
      })
      .catch((cause: unknown) => {
        if (cause instanceof ThreadAccessError) reply.resolve(error(403));
        else if (cause instanceof ThreadBusyError) reply.resolve(error(409));
        else {
          options.onError(cause);
          reply.resolve(error(503));
        }
      })
      .finally(() => tasks.delete(task));
    tasks.add(task);
    return reply.promise;
  }
  return {
    async handle(request, auth, traceId) {
      try {
        return await handle(request, auth, traceId);
      } catch (cause) {
        if (cause instanceof Response) return cause;
        throw cause;
      }
    },
    async close() {
      shutdown.abort();
      await Promise.all(tasks);
    },
  };
}
