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
import { availableAttachmentTokens } from "./attachment-budget";
import {
  type AttachmentInputs,
  attachmentProjection,
  ChatRejected,
  reconstructAttachments,
  submittedFiles,
  type AttachmentOperations,
} from "./attachments";
import { pinnedMessages } from "./compaction";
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
import {
  finishReservation,
  markApprovalDispatched,
  recoverExpiredRuns,
  requireIdleThread,
} from "./runs";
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
const cancelInput = z.object({
  threadId: identifier,
  runId: identifier,
  forwardedProps: z.strictObject({}).optional(),
});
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
  attachments?: AttachmentOperations;
  loadRun(): Promise<{
    profile: Omit<AgentProfile, "id">;
    memory: AgentMemory;
    adapter: AnyTextAdapter;
    attachmentInputs?: AttachmentInputs;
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
    const { persistence, authorize, ensure, checkSubmission, appendSubmission } =
      createChatPersistence({
        ...options,
        onError: onStoreError,
        owner,
        traceId,
      });
    const search = new URL(request.url).searchParams;
    const ownedRun = (id: string) => persistence.stores.runs.get(id);
    const offset = request.headers.get("Last-Event-ID") ?? search.get("offset");
    if (offset !== null) {
      if (request.method !== "GET") return error(400);
      const runId = resolveResumeRunId(request);
      if (!runId || !identifier.safeParse(runId).success || !/^(?:-1|\d{1,9})$/.test(offset))
        return error(400);
      const run = await ownedRun(runId);
      if (!run) return error(403);
      if (run.status === "running") await recoverExpiredRuns(options, run.threadId);
      return delivery.replay(owner, run, offset, request.signal);
    }
    if (request.method === "GET") {
      const threadId = search.get("threadId");
      if (!threadId || !identifier.safeParse(threadId).success) return error(400);
      // Reconstruction is a finite snapshot. The client tails its activeRun via the offset GET above.
      const snapshot = await reconstructChat(persistence, request, {
        includeRuns: true,
        async authorize(threadId) {
          if (!(await authorize(threadId))) return false;
          await recoverExpiredRuns(options, threadId);
          return true;
        },
      });
      return options.attachments
        ? reconstructAttachments(
            snapshot,
            options.attachments,
            { auth, threadId, agentId },
            request.signal,
          )
        : snapshot;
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
    const [params, body] = await Promise.all([
      chatParamsFromRequest(request.clone()),
      request.json().catch(() => null),
    ]);
    const attachmentIds = submittedFiles(body);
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
    const attachments = options.attachments;
    if (attachmentIds && !attachments) return error(503);
    const submission = attachmentIds && {
      auth,
      threadId,
      agentId,
      messageId: messages[0]!.id!,
      attachmentIds,
    };
    const fingerprint = submission
      ? attachments!.fingerprint(JSON.stringify([messages[0]!.content, attachmentIds]))
      : undefined;
    async function check() {
      if (resume) {
        if (!(await authorize(threadId))) throw new ThreadAccessError();
        return;
      }
      const exists = await checkSubmission(threadId, messages[0]!.id!, fingerprint);
      if (submission && !exists && !z.uuidv4().safeParse(threadId).success)
        throw new ResumeError(400);
    }
    if (!resume) await check();
    return delivery.start(request, (signal, respond) => {
      const locks = threadLocks(redis, prefix, signal, onStoreError);
      return trace.getTracer("@workspace/agent").startActiveSpan("agent.chat", (span) =>
        locks
          .withLock(threadId, async (lease) => {
            await check();
            await requireIdleThread(options, threadId);
            const pending = await persistence.stores.interrupts.listPending(threadId);
            if (!resume && pending.length) throw new ResumeError(409);
            // Replays and cancellation remain available even before models are configured.
            const {
              profile: definition,
              adapter,
              memory,
              attachmentInputs: inputs,
            } = await options.loadRun();
            const dynamicTools = options.loadTools
              ? await options.loadTools(auth, lease)
              : undefined;
            const correlation = span.isRecording() ? span.spanContext() : undefined;
            const agentRun = {
              agentId,
              threadId,
              runId,
              traceId: correlation?.traceId ?? traceId,
              spanId: correlation?.spanId,
            };
            const materials =
              attachments &&
              attachmentProjection(
                attachments,
                {
                  inputs,
                  auth: { ...auth, agentRun },
                  threadId,
                  agentId,
                },
                redactChatText,
                submission?.messageId,
                !!resume,
              );
            try {
              const profile = {
                ...definition,
                id: agentId,
                tools: [...definition.tools, ...(materials?.tools ?? [])],
              };
              const runRegistry = new ToolRegistry(
                defineAgentProfile({
                  ...profile,
                  tools: [...profile.tools, ...(dynamicTools?.tools ?? [])],
                }),
              );
              const forms = profile.forms ?? [];
              if (submission) {
                const required = await attachments!.validate({ ...submission, inputs }, lease);
                const history = await persistence.stores.messages.loadThread(threadId);
                const available = availableAttachmentTokens(
                  [...pinnedMessages(profile, [...history, ...messages])],
                  profile.systemPrompts,
                  runRegistry.tools(auth),
                );
                if (required > available)
                  throw new ChatRejected(400, { reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
              }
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
              const metering = await meteringMiddleware(
                options.meter,
                auth,
                profile.id,
                agentRun.traceId,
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

              const startedAt = Date.now();
              async function reserve(source: DbClient) {
                const reserved = await source
                  .insert(runs)
                  .values({
                    runId,
                    threadId,
                    traceId: agentRun.traceId,
                    details: { spanId: agentRun.spanId, reserved: true, claimAt: batch?.decidedAt },
                    status: "running",
                    startedAt,
                    parentRunId: batch?.interruptedRunId,
                    submittedMessageId: submission?.messageId,
                    requestFingerprint: fingerprint,
                  })
                  .onConflictDoNothing()
                  .returning({ id: runs.runId });
                if (!reserved.length) throw new ThreadBusyError();
              }
              await db.transaction(async (tx) => {
                await ensure(
                  threadId,
                  firstContent ? deriveThreadTitle(firstContent) : undefined,
                  tx,
                );
                await reserve(tx);
                if (batch) await batch.claim(tx);
                if (submission) {
                  const files = await attachments!.bind(tx, { ...submission, inputs });
                  const committed: ModelMessage = {
                    role: "user",
                    id: submission.messageId,
                    content: redactChatText(firstContent!),
                    metadata: { attachments: files },
                  };
                  await appendSubmission(tx, threadId, committed);
                  messages[0] = committed;
                }
              });
              let output: ReturnType<typeof delivery.open> | undefined;
              try {
                const evaluation = runtimeEvalMiddleware(
                  agentRun,
                  auth,
                  options.evaluation,
                  batch?.outcomes ?? [],
                  redactChatText,
                );
                const approval = approvalMiddleware(auth, batch?.consume, {
                  audit: options.audit,
                  beforeDispatch: () => markApprovalDispatched(db, { threadId, runId, startedAt }),
                  onDenied: () => evaluation.violations.add("permission"),
                  onError: options.onError,
                  stopAfterWrite: profile.stopAfterWrite,
                });
                output = delivery.open(owner, { runId, startedAt }, lease);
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
                    attachments: materials?.middleware,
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
                await output.send(stream, respond, materials?.transcribing);
              } finally {
                output?.close();
                await finishReservation(
                  { db, redis, prefix, owner },
                  { threadId, runId, startedAt },
                  lease.aborted || output?.controller.signal.aborted ? "aborted" : "failed",
                );
                if (batch) {
                  const run = await persistence.stores.runs.get(runId);
                  if (run?.status !== "completed" && run?.status !== "interrupted")
                    await batch.releaseUnexecuted(db).catch(onStoreError);
                }
              }
            } finally {
              materials?.clear();
              await dynamicTools?.close().catch(options.onError);
            }
          })
          .catch((cause: unknown) => {
            if (cause instanceof ChatRejected) respond(cause.response());
            else if (cause instanceof ResumeError) respond(error(cause.status));
            else if (
              cause instanceof Error &&
              z.object({ code: z.literal("23505") }).safeParse(cause.cause).success
            )
              respond(error(409));
            else if (cause instanceof ThreadAccessError) respond(error(403));
            else if (cause instanceof ThreadBusyError)
              respond(Response.json({ reasonCode: "THREAD_BUSY" }, { status: 409 }));
            else {
              // A driver error may include SQL parameters with filenames or prompts.
              options.onError(submission ? new Error("Conversation submission failed") : cause);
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
        if (cause instanceof ChatRejected) return cause.response();
        if (cause instanceof ResumeError) return error(cause.status);
        if (cause instanceof ThreadAccessError) return error(403);
        throw cause;
      }
    },
    close: delivery.close,
  };
}
