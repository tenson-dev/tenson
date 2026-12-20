import {
  type ChatMiddleware,
  type ChatMiddlewareConfig,
  type ModelMessage,
  type UIMessage,
} from "@tanstack/ai";
import { type DatabaseTransaction, schema } from "@tenson/db";
import {
  agentAttachmentIds,
  agentPageContextSchema,
  type AgentPageContext,
  agentSkillRefSchema,
  type AgentSkillRef,
  type TranscriptionProgress,
  type ChatRejection,
  type MessageAttachment,
  type MessageAttachmentView,
} from "@tenson/shared";
import { z } from "zod";

import { transcription } from "../transcription-activity";
import {
  type AttachmentMaterial,
  availableAttachmentTokens,
  projectDocuments,
} from "./attachment-budget";
import type { AttachmentPage, AttachmentQuery } from "./attachment-query";
import { attachmentTools } from "./attachment-tools";
import type { AgentAuthContext } from "./registry";

export interface AttachmentInputs {
  image?: "data" | "url";
  pdf?:
    | { transport: "inline" }
    | {
        transport: "file";
        modelId: string;
        name: string;
        connectionId: string;
        connectionVersion: number;
      };
  transcription?: Pick<typeof schema.agentModels.$inferSelect, "name" | "connectionId"> & {
    modelId: string;
    connectionVersion: number;
  };
}
export interface AttachmentContext {
  inputs?: AttachmentInputs;
  onTranscription?: (messageId: string, progress: TranscriptionProgress) => void;
  auth: AgentAuthContext;
  threadId: string;
  agentId: string;
}
export interface AttachmentSelection {
  messageId: string;
  attachmentIds: number[];
}
type Submission = AttachmentContext & AttachmentSelection;
type Batch = AttachmentContext & { selections: AttachmentSelection[] };
export interface AttachmentOperations {
  fingerprint: (value: string) => string;
  validate: (input: Submission, signal: AbortSignal) => Promise<number>;
  bind: (tx: DatabaseTransaction, input: Submission) => Promise<MessageAttachment[]>;
  release: (tx: DatabaseTransaction, threadId: string, messageIds?: string[]) => Promise<void>;
  visible: (
    input: Batch & { verifyTranscription?: boolean },
    previewSignal?: AbortSignal,
  ) => Promise<Map<string, Map<number, MessageAttachmentView>>>;
  query: (
    input: AttachmentContext & {
      messageId?: string;
      fileIndex?: number;
      query: AttachmentQuery;
      maxCharacters: number;
    },
    signal: AbortSignal,
  ) => Promise<AttachmentPage | undefined>;
  read: (
    input: Batch & { submittedId?: string },
    signal: AbortSignal,
  ) => Promise<Map<string, AttachmentMaterial[]>>;
}

export class ChatRejected extends Error {
  constructor(
    readonly status: 400 | 403 | 409,
    readonly details: ChatRejection,
  ) {
    super("Chat request rejected");
  }
  response() {
    return Response.json(this.details, { status: this.status });
  }
}

export interface AgentModelOverride {
  modelId?: string;
  reasoningEffort?: (typeof schema.agentReasoningEfforts)[number] | null;
}

export interface ResolvedAgentModel {
  connectionId?: string;
  api?: (typeof schema.agentModelApis)[number];
  modelId: string;
  modelName?: string;
  reasoningEffort: (typeof schema.agentReasoningEfforts)[number] | null;
  overridden?: boolean;
}

const retryActionSchema = z.enum(["regenerate", "edit"]);
const retryMessageIdSchema = z.string().regex(/^[\w.-]{1,128}$/);

export type RetryAction = z.output<typeof retryActionSchema>;

// Validate the original envelope too. The SDK drops unknown fields, including
// legacy parts, before returning chat params, which could hide client media.
const inbound = z.strictObject({
  threadId: z.string(),
  runId: z.string(),
  protocolVersion: z.string().optional(),
  parentRunId: z.string().optional(),
  state: z.unknown().optional(),
  tools: z.array(z.unknown()),
  context: z.array(z.unknown()),
  messages: z.array(
    z.union([
      z.strictObject({ role: z.literal("user"), id: z.string(), content: z.string() }),
      z.object({
        id: z.string(),
        role: z.enum(["assistant", "tool", "system", "developer", "activity", "reasoning"]),
        metadata: z.never().optional(),
        parts: z.never().optional(),
        attachments: z.never().optional(),
      }),
    ]),
  ),
  resume: z.array(z.unknown()).optional(),
  forwardedProps: z
    .strictObject({
      attachmentIds: agentAttachmentIds.optional(),
      pageContext: agentPageContextSchema.optional(),
      skillName: agentSkillRefSchema.optional(),
      modelId: z.uuid().optional(),
      reasoningEffort: z.enum(schema.agentReasoningEfforts).nullable().optional(),
      action: retryActionSchema.optional(),
      targetMessageId: retryMessageIdSchema.optional(),
      // Never take ownership or the target thread from forwarded application state.
      userId: z.string().optional(),
      threadId: z.string().optional(),
    })
    .optional(),
});

export function parseChatInbound(body: unknown): {
  attachmentIds?: number[];
  pageContext?: AgentPageContext;
  skillName?: AgentSkillRef;
  modelOverride?: AgentModelOverride;
  action?: RetryAction;
  targetMessageId?: string;
} {
  const parsed = inbound.safeParse(body);
  if (!parsed.success) throw new Response(null, { status: 400 });
  const ids = parsed.data.forwardedProps?.attachmentIds;
  const pageContext = parsed.data.forwardedProps?.pageContext;
  const skillName = parsed.data.forwardedProps?.skillName;
  const modelId = parsed.data.forwardedProps?.modelId;
  const reasoningEffort = parsed.data.forwardedProps?.reasoningEffort;
  const hasModelOverride = modelId !== undefined || reasoningEffort !== undefined;
  const action = parsed.data.forwardedProps?.action;
  const targetMessageId = parsed.data.forwardedProps?.targetMessageId;
  if (ids && (parsed.data.resume || !z.uuidv4().safeParse(parsed.data.messages.at(-1)?.id).success))
    throw new Response(null, { status: 400 });
  if (pageContext && parsed.data.resume) throw new Response(null, { status: 400 });
  if (skillName && (parsed.data.resume || action === "regenerate"))
    throw new Response(null, { status: 400 });
  if (hasModelOverride && parsed.data.resume) throw new Response(null, { status: 400 });
  if (targetMessageId && !action) throw new Response(null, { status: 400 });
  if (action && (parsed.data.resume || ids)) throw new Response(null, { status: 400 });
  if (action === "edit" && !targetMessageId) throw new Response(null, { status: 400 });
  return {
    attachmentIds: ids,
    pageContext,
    skillName,
    action,
    targetMessageId,
    ...(hasModelOverride
      ? {
          modelOverride: {
            ...(modelId !== undefined ? { modelId } : {}),
            ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          },
        }
      : {}),
  };
}

export function submittedFiles(body: unknown) {
  return parseChatInbound(body).attachmentIds;
}

type ChatMessage = ModelMessage | UIMessage;

function selections(messages: readonly ChatMessage[]) {
  return messages.flatMap((message) => {
    if (message.role !== "user" || !message.id || !message.metadata?.attachments) return [];
    const files = message.metadata.attachments as MessageAttachment[];
    return [{ messageId: message.id, attachmentIds: files.map(({ fileId }) => fileId) }];
  });
}

export async function reconstructAttachments(
  response: Response,
  operations: AttachmentOperations,
  context: AttachmentContext,
  signal: AbortSignal,
) {
  if (!response.ok) return response;
  const view = (await response.json()) as { messages: UIMessage[] };
  const targets = selections(view.messages);
  if (targets.length) {
    const allowed = await operations.visible({ ...context, selections: targets }, signal);
    const byId = new Map(targets.map((row) => [row.messageId, row.attachmentIds]));
    for (const message of view.messages) {
      const ids = byId.get(message.id);
      if (!ids) continue;
      message.metadata = {
        ...message.metadata,
        attachments: ids.map((id) => allowed.get(message.id)?.get(id) ?? { unavailable: true }),
      };
    }
  }
  // The UI needs coordinates only. Tool arguments can identify a File from
  // outside this history page or contain search text that is no longer visible.
  for (const message of view.messages) {
    for (const part of message.parts) {
      if (part.type === "tool-call" && part.name === "readAttachment") {
        part.arguments = "{}";
        delete part.input;
      }
    }
  }
  return Response.json(view, { headers: { "Cache-Control": "private, no-store" } });
}

export function attachmentProjection(
  operations: AttachmentOperations,
  context: AttachmentContext,
  redact: (text: string) => string,
  submittedId: string | undefined,
  resume: boolean,
  contextWindow: () => number | undefined,
) {
  const reads = attachmentTools(operations, context, redact);
  const names = new Set<string>(reads.tools.map((entry) => entry.tool.name));
  let registered: ChatMiddlewareConfig["tools"] = [];
  let first = true;
  let transcribing = false;
  const middleware: ChatMiddleware = {
    name: "message-attachments",
    async onConfig(ctx, config) {
      if (ctx.phase === "init") {
        registered = config.tools.filter((tool) => names.has(tool.name));
        return;
      }
      if (ctx.phase !== "beforeModel") return;
      context.onTranscription = (messageId, progress) => {
        transcribing = progress.stage === "queued" || progress.stage === "running";
        ctx.emitActivity(
          transcription,
          "transcription-" + ctx.runId + "-" + messageId + "-" + progress.fileIndex,
          progress,
        );
        if (progress.stage === "cancelled" || progress.stage === "timeout")
          ctx.abort(
            progress.stage === "timeout"
              ? "timeout"
              : typeof signal.reason === "string"
                ? signal.reason
                : undefined,
          );
      };
      const signal = ctx.signal!;
      const source = config.providerMessages ?? config.messages;
      const targets = selections(config.messages);
      const tools = config.tools.filter((tool) => !names.has(tool.name));
      if (!targets.length) return { tools };
      reads.setTargets(targets);
      const window = new Set(
        config.messages
          .filter((row) => row.role === "user")
          .slice(-3)
          .map((row) => row.id),
      );
      const retained = selections(source).filter((row) => window.has(row.messageId));
      const documents = await operations.read(
        { ...context, submittedId, selections: retained },
        signal,
      );
      if (first && resume) {
        // Restored calls already occupy their argument and location slots in
        // the transcript. Only the remaining context can hold fresh excerpts.
        const remaining = availableAttachmentTokens(
          source,
          config.systemPrompts,
          config.tools,
          contextWindow(),
        );
        reads.budget(Math.max(0, remaining * 4));
        await reads.restore(config.messages, signal);
      }
      const allowed = await operations.visible({ ...context, selections: targets });
      const current = retained.find(({ messageId }) => messageId === submittedId);
      if (first && current && allowed.get(current.messageId)?.size !== current.attachmentIds.length)
        throw new Error("Conversation attachment is no longer available");
      first = false;
      if (allowed.size) tools.push(...registered);
      // Only a fresh provider view can contain excerpts. The SDK must retain
      // the canonical questions and locations for persistence and interruptions.
      const projected = reads.project(allowed, source);
      const remaining = availableAttachmentTokens(
        projected,
        config.systemPrompts,
        tools,
        contextWindow(),
      );
      const { messages: providerMessages, available } = await projectDocuments(
        projected,
        submittedId,
        allowed,
        documents,
        remaining,
        redact,
      );
      const verifyTranscription =
        reads.hasTranscription() ||
        [...documents.values()].some((files) => files.some((file) => !!file.transcript));
      if (
        verifyTranscription ||
        providerMessages.some(
          (message) => message.role === "user" && Array.isArray(message.content),
        )
      ) {
        // Media may have taken time to prepare. Recheck every
        // reference together immediately before disclosing the mixed request.
        const latest = await operations.visible({
          ...context,
          selections: targets,
          verifyTranscription,
        });
        for (const [id, files] of allowed) {
          if ([...files.keys()].some((fileId) => !latest.get(id)?.has(fileId)))
            throw new Error("Conversation attachment access changed");
        }
      }
      // The SDK estimator prices text in units of four characters. The next
      // read must also leave room for its location and function arguments.
      reads.budget(Math.max(0, available * 4 - 1_024));
      return { providerMessages, tools };
    },
  };
  return {
    middleware,
    tools: reads.tools,
    transcribing: () => transcribing,
    clear: () => reads.clear(),
  };
}
