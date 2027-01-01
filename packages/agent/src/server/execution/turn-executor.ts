import { randomUUID } from "node:crypto";

import { trace, type Span } from "@opentelemetry/api";
import { chat, type chatParamsFromRequestBody, type ModelMessage } from "@tanstack/ai";
import {
  type AutomationRunContext,
  agentAttachmentIds,
  attachmentSubmissionKey,
} from "@tenson/shared";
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
import type { DynamicToolsResult, RuntimeOptions } from "./runtime";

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

interface TurnOptions {
  options: RuntimeOptions;
  delivery: ReturnType<typeof createStreamDelivery>;
  store: ReturnType<typeof createChatPersistence>;
  owner: StoreOptions["owner"];
  auth: AgentAuthContext;
  source: TurnSource;
  traceId?: string;
}

function validateTurnInput({ options, source, auth }: TurnOptions) {
  const { attachmentIds, action, skillName, modelOverride } = source.inbound;
  const { threadId, runId, resume } = source.params;
  const message = source.params.messages.at(-1);
  // Never spread client tools, system prompts, history, run ancestry or execution context.
  if (
    !identifier.safeParse(threadId).success ||
    !identifier.safeParse(runId).success ||
    (resume && (!resume.length || action)) ||
    (attachmentIds && (resume || action || !agentAttachmentIds.safeParse(attachmentIds).success))
  )
    return httpError(400);

  // Only a new message can own a submission. Retries use a stored message,
  // and approval resumes can legitimately arrive without any message.
  if (resume || action === "regenerate") return {};
  if (
    message?.role !== "user" ||
    !("content" in message) ||
    typeof message.content !== "string" ||
    !message.content.trim()
  )
    return httpError(400);
  if (action === "edit") return { editText: message.content };
  const userMessage = {
    role: "user" as const,
    content: message.content,
    id: message.id ?? randomUUID(),
  };
  if (!attachmentIds) return { message: userMessage };
  const operations = options.attachments;
  if (!operations) return httpError(503);
  const selection = {
    auth,
    threadId,
    agentId: options.agentId,
    messageId: userMessage.id,
    attachmentIds,
  };
  const fingerprint = operations.fingerprint(
    attachmentSubmissionKey(userMessage.content, attachmentIds, { skillName, ...modelOverride }),
  );
  return {
    message: userMessage,
    submission: { operations, selection, fingerprint, content: userMessage.content },
  };
}

type TurnInput = Exclude<ReturnType<typeof validateTurnInput>, Response>;

async function checkTurnAccess({ store, source }: TurnOptions, { message, submission }: TurnInput) {
  const { threadId } = source.params;
  if (!message) {
    if (!(await store.authorize(threadId))) throw new ThreadAccessError();
    return;
  }
  const exists = await store.checkSubmission(threadId, message.id, submission?.fingerprint);
  if (submission && !exists && !z.uuidv4().safeParse(threadId).success) throw new ResumeError(400);
}

interface LockedTurn {
  args: TurnOptions;
  input: TurnInput;
  span: Span;
  locks: ReturnType<typeof threadLocks>;
  lease: AbortSignal;
  respond: Parameters<PreparedTurn["run"]>[1];
  result: { reply: string; memorySave?: (signal: AbortSignal) => Promise<void> };
}

async function planLockedTurn({ args, input, span }: LockedTurn) {
  const { options, auth, source, store, traceId } = args;
  const { db, agentId } = options;
  const { persistence, planRetry } = store;
  const { threadId, runId, resume } = source.params;
  const { action, targetMessageId, skillName, modelOverride } = source.inbound;
  const ownedRun = (id: string) => persistence.stores.runs.get(id);
  const inbox = source.kind === "inbox" ? source.inbox : undefined;
  await checkTurnAccess(args, input);
  await requireIdleThread(options, threadId);
  const pending = await persistence.stores.interrupts.listPending(threadId);
  const [firstPending] = pending;
  // Background approvals must return through the Worker to preserve policy and delivery.
  if (
    resume &&
    !inbox &&
    firstPending &&
    Object.hasOwn((await ownedRun(firstPending.runId)) ?? {}, "automation")
  )
    throw new ResumeError(403);
  if (!resume && pending.length) {
    if (action) throw new ChatRejected(409, { reasonCode: "APPROVAL_BOUNDARY_CONFLICT" });
    throw new ResumeError(409);
  }
  const retryPlan = action
    ? await planRetry(threadId, action, targetMessageId, input.editText)
    : undefined;
  const message = retryPlan?.targetMessage ?? input.message;
  const messages: ModelMessage[] = message ? [message] : [];
  // Re-verify explicit skill references against live status and Authorization Snapshot
  // before loading models, reserving a run, or consuming metering quota.
  const skillSource = (scriptsEnabled = false) =>
    createSkillSource(
      db,
      agentId,
      auth.permissions,
      options.builtinSkills,
      scriptsEnabled,
      options.definitionVersion?.definitionVersionId,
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
  const model = await options.loadRun(modelOverride, async (model, failures) => {
    await recordModelFallback(db, reservation, model, failures);
    if (modelMetadata) Object.assign(modelMetadata, model);
    return fallbackProjection?.();
  });
  const { resolvedModel, adapter } = model;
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
  return {
    pending,
    inbox,
    retryPlan,
    messages,
    skillSource,
    explicitSkillBody,
    model,
    modelMetadata,
    reservation,
    agentRun,
    contextWindow,
    setFallbackProjection: (project: () => Promise<ModelMessage[]>) => {
      fallbackProjection = project;
    },
  };
}

type TurnPlan = Awaited<ReturnType<typeof planLockedTurn>>;

async function assembleRunTools(
  { args, input, lease }: LockedTurn,
  plan: TurnPlan,
  dynamicTools: DynamicToolsResult | undefined,
  materials: ReturnType<typeof attachmentProjection> | undefined,
) {
  const { options, auth, source, store } = args;
  const { db, agentId } = options;
  const { persistence } = store;
  const { threadId, runId, resume } = source.params;
  const { pageContext, skillName } = source.inbound;
  const {
    model: { profile: definition, attachmentInputs: inputs },
    reservation,
    explicitSkillBody,
    messages,
    contextWindow,
    pending,
    inbox,
  } = plan;
  const { submission } = input;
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
      options.onError,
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
    attachmentTokens = await submission.operations.validate(
      { ...submission.selection, inputs },
      lease,
    );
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
  return {
    profile,
    runRegistry,
    forms,
    systemPrompts,
    attachmentTokens,
    batch,
    delegation,
    evidence,
    materials,
  };
}

type RunTools = Awaited<ReturnType<typeof assembleRunTools>>;

// The receipt, attachment bindings and transcript entry must commit in the same transaction.
async function commitRunReservation(
  { args, input: { submission } }: LockedTurn,
  {
    agentRun,
    reservation,
    messages,
    retryPlan,
    model: { attachmentInputs: inputs, resolvedModel },
  }: TurnPlan,
  batch: RunTools["batch"],
) {
  const {
    options,
    store: { ensure, appendSubmission },
    source,
  } = args;
  const { threadId } = reservation;
  const { action } = source.inbound;
  const firstContent = messages[0]?.content;
  await options.db.transaction(async (tx) => {
    const attribution = await ensure(
      threadId,
      // Run history is visible to reviewers who cannot read the automation prompt.
      source.kind === "automation"
        ? source.automation.automationName
        : typeof firstContent === "string" && firstContent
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
        submittedMessageId: submission?.selection.messageId,
        requestFingerprint: submission?.fingerprint,
        resolvedModel,
      },
      batch,
    );
    if (!submission) return;
    const files = await submission.operations.bind(tx, { ...submission.selection, inputs });
    const committed: ModelMessage = {
      role: "user",
      id: submission.selection.messageId,
      content: redactChatText(submission.content),
      metadata: { attachments: files },
    };
    await appendSubmission(tx, threadId, committed);
    messages[0] = committed;
  });
}

async function streamReservedTurn(
  { args, lease, locks, span, respond, result }: LockedTurn,
  plan: TurnPlan,
  tools: RunTools,
  meter: NonNullable<Awaited<ReturnType<typeof meteringMiddleware>>["middleware"]>,
) {
  const { options, owner, delivery, store, auth, source } = args;
  const { db, redis, prefix, agentId, onStoreError = options.onError } = options;
  const { persistence, summaries } = store;
  const { threadId, runId, resume } = source.params;
  const { skillName, action } = source.inbound;
  const {
    agentRun,
    reservation,
    retryPlan,
    messages,
    skillSource,
    explicitSkillBody,
    modelMetadata,
    model: { adapter, memory, evaluation: evaluationSink },
  } = plan;
  const {
    batch,
    runRegistry,
    profile,
    forms,
    systemPrompts,
    materials,
    attachmentTokens,
    delegation,
    evidence,
  } = tools;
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
      subagents: agents.length ? { agents, limits: { maxDepth: 1, maxCalls: 3 } } : undefined,
      middleware: composeMiddleware({
        locks,
        attachments: materials?.middleware,
        setFallbackProjection: plan.setFallbackProjection,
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
        meter,
        delegation: delegation?.middleware,
        registry: runRegistry,
        auth,
        persistence,
        approval: approval.middleware,
        profile,
        memory: source.kind === "http" ? memory : undefined,
        scheduleMemorySave: (save) => {
          result.memorySave = save;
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
    if (source.kind === "http") await output.send(stream, respond, materials?.transcribing);
    else {
      // Drain the turn through the same middleware. An interrupt ends the stream
      // and persists its checkpoint without a connected SSE reader.
      for await (const chunk of stream) {
        if (chunk.type === "TEXT_MESSAGE_CONTENT" && result.reply.length < 8000)
          result.reply += chunk.delta;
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
}

async function executeLockedTurn(turn: LockedTurn) {
  const {
    args: { options, source, auth },
    input: { submission },
    lease,
    respond,
  } = turn;
  const plan = await planLockedTurn(turn);
  const {
    model: { adapter, attachmentInputs: inputs },
    agentRun,
    modelMetadata,
    contextWindow,
  } = plan;
  const { threadId, resume } = source.params;
  const { attachments, agentId } = options;
  const dynamicTools = options.loadTools ? await options.loadTools(auth, lease) : undefined;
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
      submission?.selection.messageId,
      !!resume,
      contextWindow,
      options.policy?.attachmentReadTurnCharacters,
    );
  try {
    const tools = await assembleRunTools(turn, plan, dynamicTools, materials);
    const metering = await meteringMiddleware(
      options.meter,
      auth,
      tools.profile.id,
      agentRun.traceId,
      modelMetadata,
      adapter,
    );
    if (!metering.middleware) {
      const result = metering.decision;
      respond(
        new Response(null, {
          status: result.status,
          headers: result.status === 429 ? { "Retry-After": String(result.retryAfter) } : {},
        }),
      );
      return;
    }
    await commitRunReservation(turn, plan, tools.batch);
    // Only a committed chat resume decides these approvals. Inbox decisions already committed before dispatch.
    if (turn.args.source.kind === "http" && tools.batch?.approvalIds.length) {
      await options
        .onApprovalDecision?.(tools.batch.approvalIds)
        .catch(options.onStoreError ?? options.onError);
    }
    await streamReservedTurn(turn, plan, tools, metering.middleware);
  } finally {
    materials?.clear();
    await dynamicTools?.close().catch(options.onError);
  }
}

export async function prepareTurn(args: TurnOptions): Promise<PreparedTurn | Response> {
  const { options, delivery, source } = args;
  const { redis, prefix, onStoreError = options.onError } = options;
  const { threadId, runId, resume } = source.params;
  if (delivery.closed) return httpError(503);
  const input = validateTurnInput(args);
  if (input instanceof Response) return input;
  // Fail fast before starting delivery, then recheck ownership under the thread lease.
  if (!resume) await checkTurnAccess(args, input);
  const result: LockedTurn["result"] = { reply: "" };

  const run = (signal: AbortSignal, respond: (response: Response) => void) => {
    const locks = threadLocks(redis, prefix, signal, onStoreError, options.policy?.runDeadlineMs);
    return trace.getTracer("@tenson/agent").startActiveSpan("agent.chat", (span) =>
      locks
        .withLock(threadId, (lease) =>
          executeLockedTurn({ args, input, span, locks, lease, respond, result }),
        )
        .then(() => {
          // Deferred memory work starts only after the producer releases the thread lease.
          if (result.memorySave) delivery.background(result.memorySave);
        })
        .catch((cause: unknown) => {
          respond(
            toRuntimeErrorResponse(cause, {
              redactError: Boolean(input.submission),
              onError: options.onError,
            }),
          );
        })
        .finally(() => span.end()),
    );
  };

  return { run, getReply: () => result.reply, threadId, runId };
}
