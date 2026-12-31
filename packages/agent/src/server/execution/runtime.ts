import { randomUUID } from "node:crypto";

import { chatParamsFromRequest, chatParamsFromRequestBody, resolveResumeRunId } from "@tanstack/ai";
import { reconstructChat } from "@tanstack/ai-persistence";
import type { AutomationRunContext } from "@tenson/shared";

import {
  type AttachmentInputs,
  reconstructAttachments,
  type AttachmentOperations,
} from "../attachments/attachments";
import type { EvaluationSink } from "../evaluators/runtime";
import type { AgentAuditEvent } from "../interrupts/approval";
import type { QueuedApproval } from "../interrupts/resume-guard";
import type { AgentMemory } from "../memory";
import type { OnModelFallback, RunAdapter } from "../models/model-fallback";
import { createChatPersistence, type StoreOptions } from "../persistence/persistence";
import type { DelegationOptions } from "../tools/delegation";
import type { AgentAuthContext, AgentProfile, AgentToolEntry } from "../tools/registry";
import type { BoundSkill } from "../tools/skills";
import { createStreamDelivery } from "./delivery";
import { redactChatText, type AgentMeter } from "./middleware";
import {
  type AgentModelOverride,
  cancelInput,
  httpError,
  identifier,
  mapKnownRuntimeError,
  parseChatInbound,
  type ResolvedAgentModel,
} from "./protocol";
import { authorizationSummary, recoverExpiredRuns } from "./runs";
import { prepareTurn, type TurnSource } from "./turn-executor";

type AutomationTurn = { prompt: string; signal: AbortSignal; automation: AutomationRunContext };
interface InboxTurn {
  automation?: AutomationRunContext;
  threadId: string;
  inbox: ReadonlyMap<string, QueuedApproval>;
  signal: AbortSignal;
}

export type BackgroundTurnResult =
  | { runId: string; threadId: string; status: string; summary: string; toolNames: string[] }
  | { rejected: number; runId?: string };

export interface AgentRuntime {
  runBackground(
    input: AutomationTurn | InboxTurn,
    auth: AgentAuthContext,
  ): Promise<BackgroundTurnResult>;
  handle(request: Request, auth: AgentAuthContext, traceId?: string): Promise<Response>;
  close(): Promise<void>;
}

export interface DynamicToolsResult {
  readonly authNeeded?: readonly string[];
  readonly tools: readonly AgentToolEntry[];
  readonly close: () => Promise<void>;
}

export interface RuntimePolicy {
  readonly runDeadlineMs?: number;
  readonly approvalTimeoutMinutes?: number;
  readonly approvalNotifyDelayMs?: number;
  readonly maxVisibleSkills?: number;
  readonly toolCacheTtlMs?: number;
  readonly defaultContextWindow?: number;
  readonly compactionTriggerRatio?: number;
  readonly compactionTimeoutMs?: number;
  readonly attachmentReadTurnCharacters?: number;
  readonly judgeMaxChars?: number;
}

export interface RuntimeOptions extends Omit<
  StoreOptions,
  "owner" | "traceId" | "onApproval" | "authzSnapshot"
> {
  onApproval?: (id: string, delay: number) => Promise<void>;
  onApprovalDecision?: (interruptIds: string[]) => Promise<void>;
  agentId: string;
  definitionVersion: NonNullable<StoreOptions["definitionVersion"]>;
  policy?: RuntimePolicy;
  delegation?: DelegationOptions;
  builtinSkills?: readonly BoundSkill[];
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
  const { agentId, onStoreError = options.onError } = options;

  function createScopedStore(
    auth: AgentAuthContext,
    traceId: string | undefined,
    liveSignal?: AbortSignal,
  ) {
    const owner = {
      userId: auth.userId,
      deptId: auth.deptId,
      agentId,
      apiKeyId: auth.apiKeyId,
    };
    const store = createChatPersistence({
      ...options,
      approvalTimeoutMinutes:
        options.approvalTimeoutMinutes ?? options.policy?.approvalTimeoutMinutes,
      runtimeMode: auth.automationId === undefined ? undefined : "automation",
      onError: onStoreError,
      onApproval(id) {
        // A durable reader may detach without cancelling the producer. Give live chat a chance to decide first.
        const notifyDelayMs = options.policy?.approvalNotifyDelayMs ?? 30_000;
        const delay = liveSignal && !liveSignal.aborted ? notifyDelayMs : 0;
        void options.onApproval?.(id, delay).catch(onStoreError);
      },
      owner,
      authzSnapshot: authorizationSummary(auth),
      traceId,
    });
    return { owner, store };
  }

  async function handleReplay(
    request: Request,
    store: ReturnType<typeof createChatPersistence>,
    owner: StoreOptions["owner"],
    offset: string,
  ): Promise<Response> {
    if (request.method !== "GET") return httpError(400);
    const runId = resolveResumeRunId(request);
    if (!runId || !identifier.safeParse(runId).success || !/^(?:-1|\d{1,9})$/.test(offset))
      return httpError(400);
    const run = await store.persistence.stores.runs.get(runId);
    if (!run) return httpError(403);
    if (run.status === "running") await recoverExpiredRuns(options, run.threadId);
    return delivery.replay(owner, run, offset, request.signal);
  }

  async function handleReconstruct(
    request: Request,
    store: ReturnType<typeof createChatPersistence>,
    auth: AgentAuthContext,
    threadId: string | null,
  ): Promise<Response> {
    if (!threadId || !identifier.safeParse(threadId).success) return httpError(400);
    // Reconstruction is a finite snapshot. The client tails its activeRun via the offset GET above.
    const snapshot = await reconstructChat(store.persistence, request, {
      includeRuns: true,
      async authorize(id) {
        if (!(await store.authorize(id))) return false;
        await recoverExpiredRuns(options, id);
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
    return store.annotateApprovalBoundaries(withAttachments, threadId);
  }

  async function handleCancel(
    request: Request,
    store: ReturnType<typeof createChatPersistence>,
    owner: StoreOptions["owner"],
  ): Promise<Response> {
    const result = cancelInput.safeParse(await request.json().catch(() => null));
    if (!result.success) return httpError(400);
    const { threadId, runId } = result.data;
    const run = await store.persistence.stores.runs.get(runId);
    if (run?.threadId !== threadId) return httpError(403);
    if (run.status === "running") await delivery.cancel(owner, run);
    return httpError(204);
  }

  async function handleHttp(
    request: Request,
    auth: AgentAuthContext,
    traceId?: string,
  ): Promise<Response> {
    if (delivery.closed) return httpError(503);
    const { owner, store } = createScopedStore(auth, traceId, request.signal);
    const search = new URL(request.url).searchParams;
    const offset = request.headers.get("Last-Event-ID") ?? search.get("offset");
    if (offset !== null) return handleReplay(request, store, owner, offset);
    if (request.method === "GET")
      return handleReconstruct(request, store, auth, search.get("threadId"));
    if (search.has("cancel")) return handleCancel(request, store, owner);

    const [params, body] = await Promise.all([
      chatParamsFromRequest(request.clone()),
      request.json().catch(() => null),
    ]);
    const inbound = parseChatInbound(body);
    const source: TurnSource = {
      kind: "http",
      params,
      inbound,
      idempotencyKey: request.headers.get("Idempotency-Key"),
    };
    const prepared = await prepareTurn({ options, delivery, store, owner, auth, source, traceId });
    if (prepared instanceof Response) return prepared;
    return delivery.start(request, prepared.run);
  }

  async function runBackgroundTurn(
    input: AutomationTurn | InboxTurn,
    auth: AgentAuthContext,
    traceId: string,
  ): Promise<BackgroundTurnResult> {
    if (delivery.closed) return { rejected: 503 };
    const { owner, store } = createScopedStore(auth, traceId);
    const inbox = "inbox" in input ? input.inbox : undefined;
    const body = {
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
    const params = await chatParamsFromRequestBody(body);
    const inbound = parseChatInbound(body);
    const source: TurnSource =
      "inbox" in input
        ? { kind: "inbox", params, inbound, automation: input.automation, inbox: input.inbox }
        : { kind: "automation", params, inbound, automation: input.automation };
    const prepared = await prepareTurn({ options, delivery, store, owner, auth, source, traceId });
    if (prepared instanceof Response) return { rejected: prepared.status };

    let rejection: Response | undefined;
    await prepared.run(input.signal, (response) => {
      rejection = response;
    });
    // Only link to a Run if reservation succeeded. Quota and ownership checks may reject before it exists.
    const saved = await store.persistence.stores.runs.get(prepared.runId);
    if (rejection) return { rejected: rejection.status, runId: saved ? prepared.runId : undefined };
    if (!saved) return { rejected: 503 };
    return {
      runId: prepared.runId,
      threadId: prepared.threadId,
      status: saved.status,
      toolNames: Array.from(auth.automationTools ?? []),
      summary: redactChatText(prepared.getReply()).trim().slice(0, 2000),
    };
  }

  return {
    async runBackground(input, auth) {
      input.signal.throwIfAborted();
      const effectiveAuth =
        auth.automationId !== undefined ? { ...auth, automationTools: new Set<string>() } : auth;
      try {
        return await runBackgroundTurn(input, effectiveAuth, randomUUID());
      } catch (cause) {
        const known = mapKnownRuntimeError(cause);
        if (known) return { rejected: known.status };
        throw cause;
      }
    },
    async handle(request, auth, traceId) {
      try {
        return await handleHttp(request, auth, traceId);
      } catch (cause) {
        const known = mapKnownRuntimeError(cause);
        if (known) return known;
        throw cause;
      }
    },
    close: delivery.close,
  };
}
