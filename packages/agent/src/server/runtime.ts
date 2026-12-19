import { randomUUID } from "node:crypto";

import { trace } from "@opentelemetry/api";
import {
  chat,
  chatParamsFromRequest,
  type ModelMessage,
  resolveResumeRunId,
  type AnyTextAdapter,
} from "@tanstack/ai";
import { reconstructChat } from "@tanstack/ai-persistence";
import { schema, type DbClient } from "@workspace/db";
import { z } from "zod";

import { approvalMiddleware, type AgentAuditEvent } from "./approval";
import { createStreamDelivery, threadLocks, ThreadBusyError } from "./delivery";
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
import {
  defineAgentProfile,
  type AgentAuthContext,
  type AgentProfile,
  type AgentToolEntry,
  ToolRegistry,
} from "./registry";
import { guardResume, ResumeError } from "./resume-guard";
import { createSkillSource } from "./skills";
import { scopedToolCache } from "./tool-cache";

const MAX_AUTO_THREAD_TITLE_LENGTH = 40;

function deriveThreadTitle(content: string): string | undefined {
  const firstLine = redactChatText(content)
    .split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .find(Boolean);
  if (!firstLine) return undefined;
  const chars = Array.from(firstLine);
  return chars.length > MAX_AUTO_THREAD_TITLE_LENGTH
    ? `${chars.slice(0, MAX_AUTO_THREAD_TITLE_LENGTH).join("").trimEnd()}…`
    : firstLine;
}

const identifier = z.string().regex(/^[\w.-]{1,128}$/);
const cancelInput = z.object({ threadId: identifier, runId: identifier });
const { agentRuns: runs } = schema;
const error = (status: number) => new Response(null, { status });

export interface AgentRuntime {
  handle(request: Request, auth: AgentAuthContext, traceId?: string): Promise<Response>;
  close(): Promise<void>;
}
export interface DynamicToolsResult {
  readonly tools: readonly AgentToolEntry[];
  readonly close: () => Promise<void>;
}

export interface RuntimeOptions extends Omit<StoreOptions, "owner" | "traceId"> {
  agentId: string;
  loadRun(): Promise<{
    profile: Omit<AgentProfile, "id">;
    memory: AgentMemory;
    adapter: AnyTextAdapter;
  }>;
  meter?: AgentMeter;
  evaluation?: EvaluationSink;
  audit?: (event: AgentAuditEvent) => Promise<void>;
  loadTools?: (auth: AgentAuthContext, signal: AbortSignal) => Promise<DynamicToolsResult>;
  onError: (cause: unknown) => void;
  onStoreError?: StoreOptions["onError"];
}

export function createAgentRuntime(options: RuntimeOptions): AgentRuntime {
  const { db, redis, prefix, agentId, onStoreError = options.onError } = options;
  const delivery = createStreamDelivery(redis, prefix);

  async function handle(request: Request, auth: AgentAuthContext, traceId?: string) {
    if (delivery.closed) return error(503);
    const { userId, deptId, apiKeyId } = auth;
    const owner = { userId, deptId, agentId, apiKeyId };
    const { persistence, authorize, ensure } = createChatPersistence({
      ...options,
      onError: onStoreError,
      owner,
      traceId,
    });
    const search = new URL(request.url).searchParams;
    const ownedRun = (id: string) => persistence.stores.runs.get(id);
    const offset = request.headers.get("Last-Event-ID") ?? search.get("offset");
    if (offset !== null) {
      const runId = resolveResumeRunId(request);
      if (!runId || !identifier.safeParse(runId).success || !/^(?:-1|\d{1,9})$/.test(offset))
        return error(400);
      const run = await ownedRun(runId);
      if (!run) return error(403);
      return delivery.replay(owner, run, offset, request.signal);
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
      if (run.status === "running") await delivery.cancel(owner, run);
      return error(204);
    }
    const params = await chatParamsFromRequest(request);
    if (delivery.closed) return error(503);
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
    return delivery.start(request, (signal, respond) => {
      const locks = threadLocks(redis, prefix, signal, onStoreError);
      return trace.getTracer("@workspace/agent").startActiveSpan("agent.chat", (span) =>
        locks
          .withLock(threadId, async (lease) => {
            if (!(await authorize(threadId))) throw new ThreadAccessError();
            // Replays and cancellation remain available even before models are configured.
            const { profile: definition, adapter, memory } = await options.loadRun();
            const profile = defineAgentProfile({ ...definition, id: agentId });
            const dynamicTools = options.loadTools
              ? await options.loadTools(auth, lease)
              : undefined;
            try {
              const runRegistry = dynamicTools?.tools.length
                ? new ToolRegistry(
                    defineAgentProfile({
                      ...profile,
                      tools: [...profile.tools, ...dynamicTools.tools],
                    }),
                  )
                : new ToolRegistry(profile);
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
                  registry: runRegistry,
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
                respond(
                  new Response(null, {
                    status: result.status,
                    headers:
                      result.status === 429 ? { "Retry-After": String(result.retryAfter) } : {},
                  }),
                );
                return;
              }
              const firstContent =
                !resume && typeof messages[0]?.content === "string"
                  ? messages[0].content
                  : undefined;
              await ensure(threadId, firstContent ? deriveThreadTitle(firstContent) : undefined);
              const agentRun = {
                agentId: profile.id,
                threadId,
                runId,
                traceId: correlation?.traceId ?? traceId,
                spanId: correlation?.spanId,
              };
              const startedAt = Date.now();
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
              const approval = approvalMiddleware(auth, batch?.consume, {
                audit: options.audit,
                onDenied: () => evaluation.violations.add("permission"),
                onError: options.onError,
                stopAfterWrite: profile.stopAfterWrite,
              });
              const output = delivery.open(owner, { runId, startedAt }, lease);
              try {
                lease.throwIfAborted();
                const agents = runRegistry.subagents(auth);
                const source =
                  profile.skills &&
                  createSkillSource(db, profile.id, auth.permissions, profile.skills);
                const cache = scopedToolCache(
                  redis,
                  prefix,
                  profile.id,
                  auth,
                  runRegistry.cachedTools(auth),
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
                  abortController: output.controller,
                  messages,
                  parentRunId: batch?.interruptedRunId,
                  systemPrompts: profile.systemPrompts,
                  tools: runRegistry.tools(auth),
                  lazyToolsConfig: { includeDescription: "first-sentence" },
                  subagents: agents.length
                    ? { agents, limits: { maxDepth: 1, maxCalls: 3 } }
                    : undefined,
                  middleware: composeMiddleware({
                    locks,
                    meter: metering.middleware,
                    registry: runRegistry,
                    auth,
                    persistence,
                    approval: approval.middleware,
                    profile,
                    memory,
                    cache,
                    evaluation,
                    inference: openInferenceMiddleware(span, profile.id, evaluation.skills),
                    source,
                    resume: batch,
                  }),
                  stream: true,
                });
                await output.send(stream, respond);
              } finally {
                output.close();
                const run = await persistence.stores.runs.get(runId);
                if (batch && run?.status !== "completed" && run?.status !== "interrupted")
                  await batch.releaseUnexecuted(db).catch(onStoreError);
                if (run?.status === "running")
                  await persistence.stores.runs.update(runId, {
                    status: output.controller.signal.aborted ? "aborted" : "failed",
                    finishedAt: Date.now(),
                  });
              }
            } finally {
              await dynamicTools?.close().catch(options.onError);
            }
          })
          .catch((cause: unknown) => {
            if (cause instanceof ResumeError) respond(error(cause.status));
            else if (
              cause instanceof Error &&
              z.object({ code: z.literal("23505") }).safeParse(cause.cause).success
            )
              respond(error(409));
            else if (cause instanceof ThreadAccessError) respond(error(403));
            else if (cause instanceof ThreadBusyError) respond(error(409));
            else {
              options.onError(cause);
              respond(error(503));
            }
          })
          .finally(() => span.end()),
      );
    });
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
    close: delivery.close,
  };
}
