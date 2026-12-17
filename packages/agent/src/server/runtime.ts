import { createHash, randomUUID } from "node:crypto";
import { ReadableStream } from "node:stream/web";

import { trace } from "@opentelemetry/api";
import {
  chat,
  chatParamsFromRequest,
  type ModelMessage,
  resolveResumeRunId,
  RUN_CANCEL_REASON,
  toServerSentEventsResponse,
  type AnyTextAdapter,
} from "@tanstack/ai";
import { reconstructChat } from "@tanstack/ai-persistence";
import { schema, type DbClient } from "@workspace/db";
import { z } from "zod";

import { approvalMiddleware, type AgentAuditEvent } from "./approval";
import { deliveryLog, threadLocks, ThreadBusyError } from "./delivery";
import { runtimeEvalMiddleware, type EvaluationSink } from "./evaluators/runtime";
import type { AgentMemory } from "./memory";
import {
  composeMiddleware,
  meteringMiddleware,
  redactChatText,
  type AgentMeter,
} from "./middleware";
import { openInferenceMiddleware } from "./observability/open-inference";
import { createChatPersistence, type StoreOptions, ThreadAccessError } from "./persistence";
import { type AgentAuthContext, type AgentProfile, ToolRegistry } from "./registry";
import { guardResume, ResumeError } from "./resume-guard";
import { createSkillSource } from "./skills";
import { scopedToolCache } from "./tool-cache";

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
  evaluation?: EvaluationSink;
  audit?: (event: AgentAuditEvent) => Promise<void>;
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
    if (shutdown.signal.aborted) return error(503);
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
      // A non-null offset selects SDK replay only. Abort the SSE pump as well as the Redis
      // poll: a slow reader may be waiting for demand, suspended between two yields.
      const controller = new AbortController();
      const stop = AbortSignal.any([request.signal, shutdown.signal]);
      if (stop.aborted) return error(503);
      const abort = () => controller.abort(stop.reason);
      stop.addEventListener("abort", abort, { once: true });
      const reader = Promise.withResolvers<void>();
      tasks.add(reader.promise);
      const log = deliveryLog(redis, key(runId, run.startedAt), offset);
      return toServerSentEventsResponse(ReadableStream.from([]), {
        abortController: controller,
        durability: {
          adapter: {
            ...log,
            async *read(cursor, signal) {
              try {
                yield* log.read(cursor, signal);
              } finally {
                stop.removeEventListener("abort", abort);
                tasks.delete(reader.promise);
                reader.resolve();
              }
            },
          },
        },
      });
    }
    if (request.method === "GET") {
      if (!identifier.safeParse(search.get("threadId")).success) return error(400);
      // Reconstruction is a finite snapshot. The client tails its activeRun via the offset GET above.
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
    if (shutdown.signal.aborted) return error(503);
    const { threadId, runId, resume } = params;
    const message = params.messages.at(-1);
    // Never spread client tools, system prompts, history, run ancestry or execution context.
    if (
      !identifier.safeParse(threadId).success ||
      !identifier.safeParse(runId).success ||
      (resume && !resume.length)
    )
      return error(400);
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
    const task = trace.getTracer("@workspace/agent").startActiveSpan("agent.chat", (span) =>
      locks
        .withLock(threadId, async (lease) => {
          if (!(await authorize(threadId))) throw new ThreadAccessError();
          const forms = profile.forms ?? [];
          const pending = await persistence.stores.interrupts.listPending(threadId);
          if (!resume && pending.length) throw new ResumeError(409);
          const batch =
            resume &&
            (await guardResume({
              pending,
              listByRun: persistence.stores.interrupts.listByRun,
              resume,
              threadId,
              key: request.headers.get("Idempotency-Key"),
              auth,
              registry,
              forms,
            }));
          const correlation = span.isRecording() ? span.spanContext() : undefined;
          const metering = await meteringMiddleware(
            options.meter,
            auth,
            profile.id,
            correlation?.traceId ?? traceId,
          );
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
          const agentRun = {
            agentId: profile.id,
            threadId,
            runId,
            traceId: correlation?.traceId ?? traceId,
            spanId: correlation?.spanId,
          };
          const startedAt = Date.now();
          const streamKey = key(runId, startedAt);
          async function reserve(source: DbClient) {
            const reserved = await source
              .insert(runs)
              .values({
                runId,
                threadId,
                traceId: agentRun.traceId,
                details: { spanId: agentRun.spanId },
                status: "running",
                startedAt,
                parentRunId: batch?.interruptedRunId,
              })
              .onConflictDoNothing()
              .returning({ id: runs.runId });
            if (!reserved.length) throw new ThreadBusyError();
          }
          if (batch) {
            await db.transaction(async (tx) => {
              await reserve(tx);
              await batch.claim(tx);
            });
          } else await reserve(db);
          const evaluation = runtimeEvalMiddleware(
            agentRun,
            auth,
            options.evaluation,
            batch?.outcomes ?? [],
            redactChatText,
          );
          const approval = approvalMiddleware(auth, batch?.approvals ?? new Map(), {
            audit: options.audit,
            onDenied: () => evaluation.violations.add("permission"),
            onError: options.onError,
            stopAfterWrite: profile.stopAfterWrite,
          });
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
            const agents = registry.subagents(auth);
            const source =
              profile.skills && createSkillSource(db, profile.id, auth.permissions, profile.skills);
            const cache = scopedToolCache(
              redis,
              prefix,
              profile.id,
              auth,
              registry.cachedTools(auth),
              onStoreError,
            );
            const stream = chat({
              adapter,
              threadId,
              runId,
              context: {
                ...auth,
                agentRun,
                recordCommitted: approval.recordCommitted,
                observeUser: evaluation.observeUser,
                observeDepartment: evaluation.observeDepartment,
              },
              resume,
              interrupts: forms.map(({ definition }) => definition),
              abortController: controller,
              messages,
              parentRunId: batch?.interruptedRunId,
              systemPrompts: profile.systemPrompts,
              tools: registry.tools(auth),
              lazyToolsConfig: { includeDescription: "first-sentence" },
              subagents: agents.length
                ? { agents, limits: { maxDepth: 1, maxCalls: 3 } }
                : undefined,
              middleware: composeMiddleware({
                locks,
                meter: metering.middleware,
                registry,
                auth,
                persistence,
                approval: approval.middleware,
                profile,
                memory: options.memory,
                cache,
                evaluation,
                inference: openInferenceMiddleware(span, profile.id, evaluation.skills),
                source,
                resume: batch,
              }),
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
            if (batch && run?.status !== "completed" && run?.status !== "interrupted")
              await batch.releaseUnexecuted(db).catch(onStoreError);
            if (run?.status === "running")
              await persistence.stores.runs.update(runId, {
                status: controller.signal.aborted ? "aborted" : "failed",
                finishedAt: Date.now(),
              });
          }
        })
        .catch((cause: unknown) => {
          if (cause instanceof ResumeError) reply.resolve(error(cause.status));
          else if (
            cause instanceof Error &&
            z.object({ code: z.literal("23505") }).safeParse(cause.cause).success
          )
            reply.resolve(error(409));
          else if (cause instanceof ThreadAccessError) reply.resolve(error(403));
          else if (cause instanceof ThreadBusyError) reply.resolve(error(409));
          else {
            options.onError(cause);
            reply.resolve(error(503));
          }
        })
        .finally(() => {
          span.end();
          tasks.delete(task);
        }),
    );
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
