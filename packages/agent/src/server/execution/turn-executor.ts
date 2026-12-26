import { randomUUID } from "node:crypto";

import { trace } from "@opentelemetry/api";
import { chat, type chatParamsFromRequestBody, type ModelMessage } from "@tanstack/ai";
import { type AutomationRunContext, attachmentSubmissionKey } from "@tenson/shared";
import { z } from "zod";

import { availableAttachmentTokens } from "../attachments/attachment-budget";
import { attachmentProjection } from "../attachments/attachments";
import { runtimeEvalMiddleware } from "../evaluators/runtime";
import { approvalMiddleware } from "../interrupts/approval";
import { guardResume, ResumeError, type QueuedApproval } from "../interrupts/resume-guard";
import { openInferenceMiddleware } from "../observability/open-inference";
import type { createChatPersistence, StoreOptions } from "../persistence/persistence";
import { createDelegation } from "../tools/delegation";
import { defineAgentProfile, type AgentAuthContext, ToolRegistry } from "../tools/registry";
import { createSkillSource, formatExplicitSkillSupplement } from "../tools/skills";
import { scopedToolCache } from "../tools/tool-cache";
import { pinnedMessages } from "./compaction";
import { type createStreamDelivery, threadLocks } from "./delivery";
import { composeMiddleware, meteringMiddleware, redactChatText } from "./middleware";
import { formatPageContextSupplement } from "./page-context";
import {
  ChatRejected,
  deriveThreadTitle,
  httpError,
  identifier,
  type ParsedChatInbound,
  ThreadAccessError,
  toRuntimeErrorResponse,
} from "./protocol";
import { runEvidence } from "./run-evidence";
import {
  finishReservation,
  markApprovalDispatched,
  recordDelegations,
  recordModelFallback,
  requireIdleThread,
  reserveRun,
} from "./runs";
import type { RuntimeOptions } from "./runtime";

type ChatParams = Awaited<ReturnType<typeof chatParamsFromRequestBody>>;

export type TurnSource =
  | {
      kind: "http";
      params: ChatParams;
      inbound: ParsedChatInbound;
      idempotencyKey: string | null;
    }
  | {
      kind: "automation";
      params: ChatParams;
      inbound: ParsedChatInbound;
      automation: AutomationRunContext;
    }
  | {
      kind: "inbox";
      params: ChatParams;
      inbound: ParsedChatInbound;
      automation?: AutomationRunContext;
      inbox: ReadonlyMap<string, QueuedApproval>;
    };

export interface PreparedTurn {
  run: (signal: AbortSignal, respond: (response: Response) => void) => Promise<void>;
  getReply: () => string;
  threadId: string;
  runId: string;
}

export async function prepareTurn({
  options,
  delivery,
  store,
  owner,
  auth,
  source,
  traceId,
}: {
  options: RuntimeOptions;
  delivery: ReturnType<typeof createStreamDelivery>;
  store: ReturnType<typeof createChatPersistence>;
  owner: StoreOptions["owner"];
  auth: AgentAuthContext;
  source: TurnSource;
  traceId?: string;
}): Promise<PreparedTurn | Response> {
  const { db, redis, prefix, agentId, onStoreError = options.onError } = options;
  const {
    persistence,
    summaries,
    authorize,
    ensure,
    checkSubmission,
    appendSubmission,
    planRetry,
  } = store;
  const { attachmentIds, pageContext, skillName, modelOverride, action, targetMessageId } =
    source.inbound;
  if (delivery.closed) return httpError(503);

  const { threadId, runId, resume } = source.params;
  const message = source.params.messages.at(-1);
  // Never spread client tools, system prompts, history, run ancestry or execution context.
  if (
    !identifier.safeParse(threadId).success ||
    !identifier.safeParse(runId).success ||
    (resume && !resume.length)
  )
    return httpError(400);

  const messages: ModelMessage[] = [];
  let firstMessageText: string | undefined;
  if (!resume && action !== "regenerate") {
    if (
      message?.role !== "user" ||
      !("content" in message) ||
      typeof message.content !== "string" ||
      !message.content.trim()
    )
      return httpError(400);
    firstMessageText = message.content;
    if (action !== "edit") {
      messages.push({ role: "user", content: message.content, id: message.id ?? randomUUID() });
    }
  }

  const attachments = options.attachments;
  if (attachmentIds && !attachments) return httpError(503);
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

  const ownedRun = (id: string) => persistence.stores.runs.get(id);
  const inbox = source.kind === "inbox" ? source.inbox : undefined;
  let reply = "";
  let memorySave: ((signal: AbortSignal) => Promise<void>) | undefined;

  const run = (signal: AbortSignal, respond: (response: Response) => void) => {
    const locks = threadLocks(redis, prefix, signal, onStoreError, options.policy?.runDeadlineMs);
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
            createSkillSource(db, agentId, auth.permissions, options.builtinSkills, scriptsEnabled);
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
          const dynamicTools = options.loadTools ? await options.loadTools(auth, lease) : undefined;
          const correlation = span.isRecording() ? span.spanContext() : undefined;
          const agentRun = {
            agentId,
            threadId,
            runId,
            traceId: correlation?.traceId ?? traceId,
            spanId: correlation?.spanId,
          };
          const contextWindow = () =>
            adapter.currentModel?.().contextWindow ?? options.policy?.defaultContextWindow;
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
              options.policy?.attachmentReadTurnCharacters,
            );
          try {
            const evidence = runEvidence(db, runId);
            const delegation =
              options.delegation &&
              (await createDelegation(
                options.delegation,
                db,
                auth,
                options.meter,
                (entries) => recordDelegations(db, reservation, entries),
                evidence,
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
            const executionMode = auth.automationId === undefined ? "chat" : "automation";
            const turnSupplements = [
              ...runRegistry.promptGuidance(auth, executionMode),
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
                key: source.kind === "http" ? source.idempotencyKey : runId,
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
              !resume && typeof messages[0]?.content === "string" ? messages[0].content : undefined;

            await db.transaction(async (tx) => {
              const attribution = await ensure(
                threadId,
                // Run history is visible to reviewers who cannot read the automation prompt.
                source.kind === "automation"
                  ? source.automation.automationName
                  : firstContent
                    ? deriveThreadTitle(firstContent)
                    : undefined,
                tx,
              );
              await reserveRun(
                tx,
                {
                  ...reservation,
                  definitionVersion: options.definitionVersion,
                  attribution,
                  automation: source.kind !== "http" ? source.automation : undefined,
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
                options.policy?.judgeMaxChars,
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
              const toolCacheTtlMs = options.policy?.toolCacheTtlMs ?? 15_000;
              const cache =
                toolCacheTtlMs > 0
                  ? scopedToolCache(
                      redis,
                      prefix,
                      profile.id,
                      auth,
                      runRegistry.cachedTools(auth),
                      onStoreError,
                      toolCacheTtlMs,
                    )
                  : undefined;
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
                    defaultContextWindow: options.policy?.defaultContextWindow,
                    triggerRatio: options.policy?.compactionTriggerRatio,
                    timeoutMs: options.policy?.compactionTimeoutMs,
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
                  maxVisibleSkills: options.policy?.maxVisibleSkills,
                  meter: metering.middleware,
                  delegation: delegation?.middleware,
                  registry: runRegistry,
                  auth,
                  persistence,
                  approval: approval.middleware,
                  profile,
                  memory: source.kind === "http" ? memory : undefined,
                  scheduleMemorySave: (save) => {
                    memorySave = save;
                  },
                  evidence: evidence(
                    {
                      agentSlug: agentId,
                      definitionVersionNumber: options.definitionVersion.definitionVersionNumber,
                      delegationPath: [],
                    },
                    runRegistry,
                    batch?.interruptIds,
                    cache,
                  ),
                  evaluation,
                  inference: openInferenceMiddleware(span, profile.id, evaluation.skills),
                  source: skillSource(runRegistry.supportsSkillScripts(auth)),
                  resume: batch,
                  skipMemorySave: action === "regenerate",
                }),
                stream: true,
              });
              if (source.kind === "http")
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
          respond(
            toRuntimeErrorResponse(cause, {
              redactError: Boolean(submission),
              onError: options.onError,
            }),
          );
        })
        .finally(() => span.end()),
    );
  };

  return { run, getReply: () => reply, threadId, runId };
}
