import { schema } from "@tenson/db";
import {
  agentAttachmentIds,
  agentPageContextSchema,
  agentSkillRefSchema,
  type AgentPageContext,
  type AgentSkillRef,
  type ChatRejection,
} from "@tenson/shared";
import { z } from "zod";

import { ResumeError } from "../interrupts/resume-guard";
import { ThreadBusyError } from "./delivery";
import { redactChatText } from "./middleware";

const MAX_AUTO_THREAD_TITLE_LENGTH = 40;

export const identifier = z.string().regex(/^[\w.-]{1,128}$/);

export const cancelInput = z.object({
  threadId: identifier,
  runId: identifier,
  forwardedProps: z.strictObject({}).optional(),
});

export class ThreadAccessError extends Error {}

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

export interface ParsedChatInbound {
  attachmentIds?: number[];
  pageContext?: AgentPageContext;
  skillName?: AgentSkillRef;
  modelOverride?: AgentModelOverride;
  action?: RetryAction;
  targetMessageId?: string;
}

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

class InvalidChatRequest extends Error {}

export function parseChatInbound(body: unknown): ParsedChatInbound {
  const parsed = inbound.safeParse(body);
  if (!parsed.success) throw new InvalidChatRequest();
  const ids = parsed.data.forwardedProps?.attachmentIds;
  const pageContext = parsed.data.forwardedProps?.pageContext;
  const skillName = parsed.data.forwardedProps?.skillName;
  const modelId = parsed.data.forwardedProps?.modelId;
  const reasoningEffort = parsed.data.forwardedProps?.reasoningEffort;
  const hasModelOverride = modelId !== undefined || reasoningEffort !== undefined;
  const action = parsed.data.forwardedProps?.action;
  const targetMessageId = parsed.data.forwardedProps?.targetMessageId;
  if (ids && (parsed.data.resume || !z.uuidv4().safeParse(parsed.data.messages.at(-1)?.id).success))
    throw new InvalidChatRequest();
  if (pageContext && parsed.data.resume) throw new InvalidChatRequest();
  if (skillName && (parsed.data.resume || action === "regenerate")) throw new InvalidChatRequest();
  if (hasModelOverride && parsed.data.resume) throw new InvalidChatRequest();
  if (targetMessageId && !action) throw new InvalidChatRequest();
  if (action && (parsed.data.resume || ids)) throw new InvalidChatRequest();
  if (action === "edit" && !targetMessageId) throw new InvalidChatRequest();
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

export function deriveThreadTitle(content: string): string | undefined {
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

export const httpError = (status: number) => new Response(null, { status });

const pgUniqueViolation = z.object({ code: z.literal("23505") });

export function mapKnownRuntimeError(cause: unknown): Response | undefined {
  if (cause instanceof InvalidChatRequest) return httpError(400);
  if (cause instanceof Response) return cause;
  if (cause instanceof ChatRejected) return cause.response();
  if (cause instanceof ResumeError) return httpError(cause.status);
  if (cause instanceof ThreadAccessError) return httpError(403);
  if (cause instanceof ThreadBusyError)
    return Response.json({ reasonCode: "THREAD_BUSY" }, { status: 409 });
  if (cause instanceof Error && pgUniqueViolation.safeParse(cause.cause).success)
    return httpError(409);
  return undefined;
}

export function toRuntimeErrorResponse(
  cause: unknown,
  { redactError, onError }: { redactError?: boolean; onError: (cause: unknown) => void },
): Response {
  const known = mapKnownRuntimeError(cause);
  if (known) return known;
  // A driver error may include SQL parameters with filenames or prompts.
  onError(redactError ? new Error("Conversation submission failed") : cause);
  return httpError(503);
}
