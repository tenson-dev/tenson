import { randomUUID } from "node:crypto";

import { trace } from "@opentelemetry/api";
import {
  chat,
  chatParamsFromRequest,
  chatParamsFromRequestBody,
  type ModelMessage,
  resolveResumeRunId,
} from "@tanstack/ai";
import { reconstructChat } from "@tanstack/ai-persistence";
import { type AutomationRunContext, attachmentSubmissionKey } from "@tenson/shared";
import { z } from "zod";

import { approvalMiddleware, type AgentAuditEvent } from "./approval";
import { availableAttachmentTokens } from "./attachment-budget";
import {
  type AgentModelOverride,
  type AttachmentInputs,
  attachmentProjection,
  ChatRejected,
  parseChatInbound,
  reconstructAttachments,
  type AttachmentOperations,
  type ResolvedAgentModel,
} from "./attachments";
import { pinnedMessages } from "./compaction";
import { createDelegation, type DelegationOptions } from "./delegation";
import { createStreamDelivery, threadLocks, ThreadBusyError } from "./delivery";
import { runtimeEvalMiddleware, type EvaluationSink } from "./evaluators/runtime";
import type { AgentMemory } from "./memory";
import {
  composeMiddleware,
  meteringMiddleware,
  redactChatText,
  type AgentMeter,
} from "./middleware";
import type { OnModelFallback, RunAdapter } from "./model-fallback";
import { openInferenceMiddleware } from "./observability/open-inference";
import { formatPageContextSupplement } from "./page-context";
import { createChatPersistence, type StoreOptions, ThreadAccessError } from "./persistence";
import {
  defineAgentProfile,
  type AgentAuthContext,
  type AgentProfile,
  type AgentToolEntry,
  ToolRegistry,
} from "./registry";
import { guardResume, ResumeError, type QueuedApproval } from "./resume-guard";
import {
  finishReservation,
  markApprovalDispatched,
  recordDelegations,
  recordModelFallback,
  recoverExpiredRuns,
  requireIdleThread,
  reserveRun,
} from "./runs";
import { createSkillSource, formatExplicitSkillSupplement } from "./skills";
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
const error = (status: number) => new Response(null, { status });

type AutomationTurn = { prompt: string; signal: AbortSignal; automation: AutomationRunContext };
interface InboxTurn {
  automation?: AutomationRunContext;
  threadId: string;
  inbox: ReadonlyMap<string, QueuedApproval>;
  signal: AbortSignal;
}
export interface AgentRuntime {
  runBackground(
    input: AutomationTurn | InboxTurn,
    auth: AgentAuthContext,
  ): Promise<
    | { runId: string; threadId: string; status: string; summary: string; toolNames: string[] }
    | { rejected: number; runId?: string }
  >;
  handle(request: Request, auth: AgentAuthContext, traceId?: string): Promise<Response>;
  close(): Promise<void>;
}
export interface DynamicToolsResult {
  readonly authNeeded?: readonly string[];
  readonly tools: readonly AgentToolEntry[];
  readonly close: () => Promise<void>;
}

export interface RuntimeOptions extends Omit<StoreOptions, "owner" | "traceId" | "onApproval"> {
  onApproval?: (id: string, delay: number) => Promise<void>;
  agentId: string;
  delegation?: DelegationOptions;
  departmentAuditSkill?: boolean;
  scheduleSkill?: boolean;
  allowedAttachmentTools?: readonly string[];
  attachments?: AttachmentOperations;
  loadRun(
    modelOverride?: AgentModelOverride,
    onFallback?: OnModelFallback,
  ): Promise<{
    profile: Omit<AgentProfile, "id">;
    memory?: AgentMemory;
    adapter: RunAdapter;
    attachmentInputs?: AttachmentInputs;
    evaluation?: EvaluationSink;
    resolvedModel?: ResolvedAgentModel;
  }>;
  meter?: AgentMeter;
  audit?: (event: AgentAuditEvent) => Promise<void>;
  loadTools?: (auth: AgentAuthContext, signal: AbortSignal) => Promise<DynamicToolsResult>;
  onError: (cause: unknown) => void;
  onStoreError?: StoreOptions["onError"];
}

export function createAgentRuntime(
  options: RuntimeOptions,
  delivery = createStreamDelivery(options.redis, options.prefix),
): AgentRuntime {
  const { db, redis, prefix, agentId, onStoreError = options.onError } = options;

  async function handle(
    input: Request | AutomationTurn | InboxTurn,
    auth: AgentAuthContext,
    traceId?: string,
  ) {
    if (delivery.closed) return error(503);
    const { userId, deptId, apiKeyId } = auth;
    const owner = { userId, deptId, agentId, apiKeyId };
    const {
      persistence,
      summaries,
      authorize,
      ensure,
      checkSubmission,
      appendSubmission,
      planRetry,
      annotateApprovalBoundaries,
    } = createChatPersistence({
      ...options,
      runtimeMode: auth.automationId === undefined ? undefined : "automation",
      onError: onStoreError,
      onApproval(id) {
        // A durable reader may detach without cancelling the producer. Give live chat a chance to decide first.
        const delay = input instanceof Request && !input.signal.aborted ? 30000 : 0;
        void options.onApproval?.(id, delay).catch(onStoreError);
      },
      owner,
      traceId,
    });
    const ownedRun = (id: string) => persistence.stores.runs.get(id);
    const inbox = "inbox" in input ? input.inbox : undefined;
    let params: Awaited<ReturnType<typeof chatParamsFromRequest>>;
    let body: unknown;
    if (input instanceof Request) {
      const request = input;
      const search = new URL(request.url).searchParams;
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
        const withAttachments = options.attachments
          ? await reconstructAttachments(
              snapshot,
              options.attachments,
              { auth, threadId, agentId },
              request.signal,
            )
          : snapshot;
        return annotateApprovalBoundaries(withAttachments, threadId);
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
      [params, body] = await Promise.all([
        chatParamsFromRequest(request.clone()),
        request.json().catch(() => null),
      ]);
    } else {
      body = {
        threadId: "threadId" in input ? input.threadId : randomUUID(),
        runId: randomUUID(),
        messages:
          "prompt" in input ? [{ role: "user", id: randomUUID(), content: input.prompt }] : [],
        resume:
          inbox &&
          Array.from(inbox, ([interruptId, { approved, reason, editedArgs }]) => ({
            interruptId,
            status: "resolved",
            payload: {
              approved,
              payload: reason ? { reason } : {},
              ...(editedArgs !== undefined && { editedArgs }),
            },
          })),
        tools: [],
        state: {},
        context: [],
        forwardedProps: {},
      };
      params = await chatParamsFromRequestBody(body);
    }
    const { attachmentIds, pageContext, skillName, modelOverride, action, targetMessageId } =
      parseChatInbound(body);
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
    let firstMessageText: string | undefined;
    if (!resume && action !== "regenerate") {
      if (
        message?.role !== "user" ||
        !("content" in message) ||
        typeof message.content !== "string" ||
        !message.content.trim()
      )
        return error(400);
      firstMessageText = message.content;
      if (action !== "edit") {
        messages.push({ role: "user", content: message.content, id: message.id ?? randomUUID() });
      }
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
      ? attachments!.fingerprint(
          attachmentSubmissionKey(firstMessageText!, attachmentIds, {
            skillName,
            ...modelOverride,
          }),
        )
      : undefined;
    async function check() {
      if (resume || action) {
        if (!(await authorize(threadId))) throw new ThreadAccessError();
        return;
      }
      const exists = await checkSubmission(threadId, messages[0]!.id!, fingerprint);
      if (submission && !exists && !z.uuidv4().safeParse(threadId).success)
        throw new ResumeError(400);
    }
    if (!resume) await check();
    let reply = "";
    let memorySave: ((signal: AbortSignal) => Promise<void>) | undefined;
    const run = (signal: AbortSignal, respond: (response: Response) => void) => {
      const locks = threadLocks(redis, prefix, signal, onStoreError);
      return trace.getTracer("@tenson/agent").startActiveSpan("agent.chat", (span) =>
        locks
          .withLock(threadId, async (lease) => {
            await check();
            await requireIdleThread(options, threadId);
            const pending = await persistence.stores.interrupts.listPending(threadId);
            // Background approvals must return through the Worker to preserve policy and delivery.
            if (
              resume &&
              !inbox &&
              pending.length &&
              Object.hasOwn((await ownedRun(pending[0]!.runId)) ?? {}, "automation")
            )
              throw new ResumeError(403);
            if (!resume && pending.length) {
              if (action) throw new ChatRejected(409, { reasonCode: "APPROVAL_BOUNDARY_CONFLICT" });
              throw new ResumeError(409);
            }
            const retryPlan = action
              ? await planRetry(threadId, action, targetMessageId, firstMessageText)
              : undefined;
            if (retryPlan) {
              messages.length = 0;
              messages.push(retryPlan.targetMessage);
            }
            // Re-verify explicit skill references against live status and Authorization Snapshot
            // before loading models, reserving a run, or consuming metering quota.
            const skillSource = (scriptsEnabled = false) =>
              createSkillSource(
                db,
                agentId,
                auth.permissions,
                options.departmentAuditSkill,
                scriptsEnabled,
                options.scheduleSkill,
              );
            let explicitSkillBody: string | undefined;
            if (skillName) {
              try {
                explicitSkillBody = await skillSource().load(skillName);
              } catch (cause) {
                if (cause instanceof Error && cause.message === "FORBIDDEN") {
                  throw new ChatRejected(403, { reasonCode: "SKILL_UNAVAILABLE" });
                }
                throw cause;
              }
            }
            let fallbackProjection: (() => Promise<ModelMessage[]>) | undefined;
            // Replays and cancellation remain available even before models are configured.
            const {
              profile: definition,
              adapter,
              memory,
              attachmentInputs: inputs,
              evaluation: evaluationSink,
              resolvedModel,
            } = await options.loadRun(modelOverride, async (model, failures) => {
              await recordModelFallback(db, reservation, model, failures);
              if (modelMetadata) Object.assign(modelMetadata, model);
              return fallbackProjection?.();
            });
            const modelMetadata = resolvedModel
              ? {
                  modelId: resolvedModel.modelId,
                  ...(resolvedModel.modelName ? { modelName: resolvedModel.modelName } : {}),
                  ...(resolvedModel.reasoningEffort !== null
                    ? { reasoningEffort: resolvedModel.reasoningEffort }
                    : {}),
                  ...(resolvedModel.overridden ? { modelOverridden: true } : {}),
                }
              : undefined;
            const reservation = { threadId, runId, startedAt: Date.now() };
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
            const contextWindow = () => adapter.currentModel?.().contextWindow;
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
                contextWindow,
              );
            try {
              const delegation =
                options.delegation &&
                (await createDelegation(options.delegation, db, auth, options.meter, (entries) =>
                  recordDelegations(db, reservation, entries),
                ));
              const profile = {
                ...definition,
                id: agentId,
                tools: [
                  ...definition.tools,
                  ...(delegation?.tools ?? []),
                  ...(materials?.tools.filter((entry) =>
                    options.allowedAttachmentTools?.includes(entry.tool.name),
                  ) ?? []),
                ],
              };
              const runRegistry = new ToolRegistry(
                defineAgentProfile({
                  ...profile,
                  tools: [...profile.tools, ...(dynamicTools?.tools ?? [])],
                }),
              );
              const forms = profile.forms ?? [];
              const turnSupplements = [
                ...(pageContext ? [formatPageContextSupplement(pageContext, redactChatText)] : []),
                ...(skillName && explicitSkillBody !== undefined
                  ? [formatExplicitSkillSupplement(skillName, explicitSkillBody)]
                  : []),
                ...(dynamicTools?.authNeeded?.length
                  ? [
                      `EXTERNAL MCP AUTHORIZATION REQUIRED: The current User has not authorized (or needs to re-authorize) these OAuth 2.1 MCP Tool Sources: ${dynamicTools.authNeeded.join(", ")}. Their tools and resources are unavailable until authorized. If the User's request depends on them, direct the User to /account?tab=mcp to complete personal authorization.`,
                    ]
                  : []),
              ];
              const systemPrompts = turnSupplements.length
                ? [...(profile.systemPrompts ?? []), ...turnSupplements]
                : profile.systemPrompts;
              let attachmentTokens = 0;
              if (submission) {
                attachmentTokens = await attachments!.validate({ ...submission, inputs }, lease);
                const history = await persistence.stores.messages.loadThread(threadId);
                const available = availableAttachmentTokens(
                  [...pinnedMessages(profile, [...history, ...messages])],
                  systemPrompts,
                  runRegistry.tools(auth),
                  contextWindow(),
                );
                if (attachmentTokens > available)
                  throw new ChatRejected(400, { reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
              }
              const batch =
                resume &&
                (await guardResume({
                  pending,
                  inbox,
                  listByRun: persistence.stores.interrupts.listByRun,
                  resume,
                  threadId,
                  key: input instanceof Request ? input.headers.get("Idempotency-Key") : runId,
                  auth,
                  registry: runRegistry,
                  forms,
                }));
              const metering = await meteringMiddleware(
                options.meter,
                auth,
                profile.id,
                agentRun.traceId,
                modelMetadata,
                adapter,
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

              await db.transaction(async (tx) => {
                await ensure(
                  threadId,
                  // Run history is visible to reviewers who cannot read the automation prompt.
                  "prompt" in input
                    ? input.automation.automationName
                    : firstContent
                      ? deriveThreadTitle(firstContent)
                      : undefined,
                  tx,
                );
                await reserveRun(
                  tx,
                  {
                    ...reservation,
                    automationId: auth.automationId,
                    automation: "automation" in input ? input.automation : undefined,
                    traceId: agentRun.traceId,
                    spanId: agentRun.spanId,
                    parentRunId: retryPlan?.parentRunId,
                    retryAction: action,
                    submittedMessageId: submission?.messageId,
                    requestFingerprint: fingerprint,
                    resolvedModel,
                  },
                  batch,
                );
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
                  evaluationSink,
                  batch?.outcomes ?? [],
                  redactChatText,
                );
                if (skillName && explicitSkillBody !== undefined) {
                  evaluation.skills.loaded.add(skillName);
                }
                const approval = approvalMiddleware(auth, batch?.consume, {
                  audit: options.audit,
                  automatic: (name) => runRegistry.automatic(auth, name),
                  beforeDispatch: () => markApprovalDispatched(db, reservation),
                  onDenied: () => evaluation.violations.add("permission"),
                  onError: options.onError,
                  stopAfterWrite: profile.stopAfterWrite,
                });
                output = delivery.open(owner, reservation, lease);
                lease.throwIfAborted();
                const agents = runRegistry.subagents(auth);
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
                  parentRunId: batch?.interruptedRunId ?? retryPlan?.parentRunId,
                  systemPrompts,
                  tools: runRegistry.tools(auth),
                  lazyToolsConfig: { includeDescription: "first-sentence" },
                  subagents: agents.length
                    ? { agents, limits: { maxDepth: 1, maxCalls: 3 } }
                    : undefined,
                  middleware: composeMiddleware({
                    locks,
                    attachments: materials?.middleware,
                    setFallbackProjection: (project) => {
                      fallbackProjection = project;
                    },
                    compaction: {
                      adapter,
                      attachmentTokens,
                      store: summaries(threadId),
                      redact: redactChatText,
                      summaryMeter: async () =>
                        (
                          await meteringMiddleware(
                            options.meter,
                            auth,
                            profile.id,
                            agentRun.traceId,
                            { ...modelMetadata, activity: "compaction" },
                            adapter,
                          )
                        ).middleware,
                    },
                    meter: metering.middleware,
                    delegation: delegation?.middleware,
                    registry: runRegistry,
                    auth,
                    persistence,
                    approval: approval.middleware,
                    profile,
                    memory: input instanceof Request ? memory : undefined,
                    scheduleMemorySave: (save) => {
                      memorySave = save;
                    },
                    cache,
                    evaluation,
                    inference: openInferenceMiddleware(span, profile.id, evaluation.skills),
                    source: skillSource(!!runRegistry.allowed(auth, "runSkillScript")),
                    resume: batch,
                    skipMemorySave: action === "regenerate",
                  }),
                  stream: true,
                });
                if (input instanceof Request)
                  await output.send(stream, respond, materials?.transcribing);
                else {
                  // Drain the turn through the same middleware. An interrupt ends the stream
                  // and persists its checkpoint without a connected SSE reader.
                  for await (const chunk of stream) {
                    if (chunk.type === "TEXT_MESSAGE_CONTENT" && reply.length < 8000)
                      reply += chunk.delta;
                  }
                }
              } finally {
                output?.close();
                await finishReservation(
                  { db, redis, prefix, owner },
                  reservation,
                  lease.aborted || output?.controller.signal.aborted ? "aborted" : "failed",
                );
              }
            } finally {
              materials?.clear();
              await dynamicTools?.close().catch(options.onError);
            }
          })
          .then(() => {
            // Deferred memory work starts only after the producer releases the thread lease.
            if (memorySave) delivery.background(memorySave);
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
    };
    if (input instanceof Request) return delivery.start(input, run);
    let rejection: Response | undefined;
    await run(input.signal, (response) => {
      rejection = response;
    });
    // Only link to a Run if reservation succeeded. Quota and ownership checks may reject before it exists.
    const saved = await ownedRun(runId);
    if (rejection) return { rejected: rejection.status, runId: saved ? runId : undefined };
    if (!saved) return error(503);
    return {
      runId,
      threadId,
      status: saved.status,
      toolNames: Array.from(auth.automationTools ?? []),
      summary: redactChatText(reply).trim().slice(0, 2000),
    };
  }
  return {
    async runBackground(input, auth) {
      input.signal.throwIfAborted();
      const result = await handle(
        input,
        auth.automationId !== undefined ? { ...auth, automationTools: new Set() } : auth,
        randomUUID(),
      );
      if (result instanceof Response) return { rejected: result.status };
      return result;
    },
    async handle(request, auth, traceId) {
      try {
        const response = await handle(request, auth, traceId);
        if (!(response instanceof Response)) throw new Error("Unexpected background result");
        return response;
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
