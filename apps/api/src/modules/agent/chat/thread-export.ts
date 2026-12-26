import { redactChatText, type AttachmentSelection } from "@tenson/agent/server";
import { attachmentLocationSchema, exportCardSchema } from "@tenson/shared";
import type { RegionalPreferences } from "@tenson/shared/i18n";
import { create as createContentDisposition } from "content-disposition";

import { createApiFormatter, createApiTranslator } from "../../../lib/http/i18n";

export interface ExportThreadRecord {
  id: string;
  title: string;
  updatedAt: Date;
}

interface RawAttachmentRef {
  fileId?: unknown;
  unavailable?: unknown;
}

interface RawToolCall {
  id?: unknown;
  function?: { name?: unknown };
  name?: unknown;
  resultMetadata?: unknown;
}

interface RawPart {
  id?: unknown;
  toolCallId?: unknown;
  type?: unknown;
  content?: unknown;
  name?: unknown;
  metadata?: unknown;
  resultMetadata?: unknown;
}

interface RawTranscriptMessage {
  id?: unknown;
  role?: unknown;
  toolCallId?: unknown;
  content?: unknown;
  parts?: unknown;
  toolCalls?: unknown;
  metadata?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extracts `(messageId, attachmentIds)` pairs from stored transcript messages so the caller can
 * re-authorize file visibility against current permissions and Data Scope before including names.
 */
export function collectTranscriptAttachmentSelections(rawMessages: unknown): AttachmentSelection[] {
  if (!Array.isArray(rawMessages)) return [];
  const selections: AttachmentSelection[] = [];
  for (const item of rawMessages) {
    if (!isRecord(item) || item.role !== "user" || typeof item.id !== "string") continue;
    if (!isRecord(item.metadata) || !Array.isArray(item.metadata.attachments)) continue;
    const attachmentIds: number[] = [];
    for (const ref of item.metadata.attachments as RawAttachmentRef[]) {
      if (isRecord(ref) && typeof ref.fileId === "number" && Number.isInteger(ref.fileId)) {
        attachmentIds.push(ref.fileId);
      }
    }
    if (attachmentIds.length > 0) {
      selections.push({ messageId: item.id, attachmentIds });
    }
  }
  return selections;
}

function sanitizeFilenameSegment(raw: string): string {
  const redacted = redactChatText(raw);
  const withoutControls = Array.from(redacted, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f ? " " : ch;
  }).join("");
  const cleaned = withoutControls
    .replace(/[/\\:*?"<>|[\]]+/g, " ")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64);
  return cleaned;
}

export function buildThreadMarkdownDisposition(thread: Pick<ExportThreadRecord, "id" | "title">) {
  const base =
    sanitizeFilenameSegment(thread.title) || sanitizeFilenameSegment(`conversation-${thread.id}`);
  const fileName = `${base || "conversation"}.md`;
  return createContentDisposition(fileName, { type: "attachment" });
}

function extractText(message: RawTranscriptMessage): string {
  if (typeof message.content === "string") {
    return redactChatText(message.content).trim();
  }
  if (Array.isArray(message.content)) {
    const chunks: string[] = [];
    for (const part of message.content as RawPart[]) {
      if (isRecord(part) && part.type === "text" && typeof part.content === "string") {
        const text = redactChatText(part.content).trim();
        if (text) chunks.push(text);
      }
    }
    return chunks.join("\n\n");
  }
  if (Array.isArray(message.parts)) {
    const chunks: string[] = [];
    for (const part of message.parts as RawPart[]) {
      if (isRecord(part) && part.type === "text" && typeof part.content === "string") {
        const text = redactChatText(part.content).trim();
        if (text) chunks.push(text);
      }
    }
    return chunks.join("\n\n");
  }
  return "";
}

function formatSourceSummary(
  toolName: string,
  resultMetadata: unknown,
  t: ReturnType<typeof createApiTranslator>,
): string | null {
  if (toolName === "exportBannedUsers") {
    const parsed = exportCardSchema.safeParse(resultMetadata);
    if (!parsed.success) return null;
    return t("agentThreadExport.exportSummary", {
      fileName: redactChatText(parsed.data.fileName),
      totalRows: parsed.data.totalRows,
    });
  }
  if (toolName === "listAttachments" || toolName === "readAttachment") {
    const parsed = attachmentLocationSchema.safeParse(resultMetadata);
    if (!parsed.success) return null;
    const fileIndex = parsed.data.fileIndex ?? 1;
    if (parsed.data.status !== "read") {
      return t("agentThreadExport.sourceDocumentStatus", {
        fileIndex,
        status: parsed.data.status,
      });
    }
    const details: string[] = [];
    if (parsed.data.sheet !== undefined) {
      details.push(t("agentThreadExport.sourceSheet", { sheet: parsed.data.sheet }));
    }
    if (parsed.data.positions.length > 0) {
      details.push(`${parsed.data.unit} ${parsed.data.positions.join(", ")}`);
    } else if (parsed.data.timeRanges?.length) {
      const ranges = parsed.data.timeRanges.map(
        (range) => `${range.startMs / 1000}s–${range.endMs / 1000}s`,
      );
      details.push(ranges.join(", "));
    }
    return t("agentThreadExport.sourceDocument", {
      fileIndex,
      positions: details.length > 0 ? details.join(" · ") : parsed.data.unit,
    });
  }
  return null;
}

function extractAppMetadata(metadata: unknown): Record<string, unknown> | undefined {
  if (!isRecord(metadata)) return undefined;
  const { tanstack: _tanstack, ...appMeta } = metadata;
  return Object.keys(appMeta).length > 0 ? appMeta : undefined;
}

function collectToolResultMetadata(rawMessages: readonly unknown[]) {
  const byCallId = new Map<string, Record<string, unknown>>();
  for (const item of rawMessages) {
    if (!isRecord(item)) continue;
    if (item.role === "tool" && typeof item.toolCallId === "string") {
      const appMeta = extractAppMetadata(item.metadata);
      if (appMeta) byCallId.set(item.toolCallId, appMeta);
    }
    if (Array.isArray(item.parts)) {
      for (const part of item.parts as RawPart[]) {
        if (!isRecord(part) || part.type !== "tool-result" || typeof part.toolCallId !== "string") {
          continue;
        }
        const appMeta = extractAppMetadata(part.metadata);
        if (appMeta) byCallId.set(part.toolCallId, appMeta);
      }
    }
  }
  return byCallId;
}

function mergeResultMetadata(
  callId: unknown,
  inlineMetadata: unknown,
  toolMetadataByCallId: ReadonlyMap<string, Record<string, unknown>>,
): unknown {
  const toolMeta = typeof callId === "string" ? toolMetadataByCallId.get(callId) : undefined;
  if (toolMeta && isRecord(inlineMetadata)) {
    return { ...toolMeta, ...inlineMetadata };
  }
  return inlineMetadata ?? toolMeta;
}

function extractAssistantSources(
  message: RawTranscriptMessage,
  toolMetadataByCallId: ReadonlyMap<string, Record<string, unknown>>,
  t: ReturnType<typeof createApiTranslator>,
): string[] {
  const summaries: string[] = [];
  if (Array.isArray(message.toolCalls)) {
    for (const call of message.toolCalls as RawToolCall[]) {
      if (!isRecord(call)) continue;
      const name =
        isRecord(call.function) && typeof call.function.name === "string"
          ? call.function.name
          : typeof call.name === "string"
            ? call.name
            : "";
      const summary = formatSourceSummary(
        name,
        mergeResultMetadata(call.id, call.resultMetadata, toolMetadataByCallId),
        t,
      );
      if (summary) summaries.push(summary);
    }
  }
  if (Array.isArray(message.parts)) {
    for (const part of message.parts as RawPart[]) {
      if (!isRecord(part) || part.type !== "tool-call" || typeof part.name !== "string") continue;
      const summary = formatSourceSummary(
        part.name,
        mergeResultMetadata(part.id, part.resultMetadata, toolMetadataByCallId),
        t,
      );
      if (summary) summaries.push(summary);
    }
  }
  return summaries;
}

function extractUserAttachments(
  message: RawTranscriptMessage,
  visibleFiles: Map<string, Map<number, { originalName: string; sizeBytes: number }>>,
  t: ReturnType<typeof createApiTranslator>,
): string[] {
  if (!isRecord(message.metadata) || !Array.isArray(message.metadata.attachments)) return [];
  const messageId = typeof message.id === "string" ? message.id : "";
  const allowed = visibleFiles.get(messageId);
  const lines: string[] = [];
  for (const ref of message.metadata.attachments as RawAttachmentRef[]) {
    if (!isRecord(ref)) continue;
    const fileId = typeof ref.fileId === "number" ? ref.fileId : undefined;
    const file = fileId !== undefined ? allowed?.get(fileId) : undefined;
    if (!file) {
      lines.push(t("agentThreadExport.attachmentUnavailable"));
      continue;
    }
    lines.push(`${redactChatText(file.originalName)} (${file.sizeBytes} B)`);
  }
  return lines;
}

function formatDateTime(date: Date, formatter: ReturnType<typeof createApiFormatter>): string {
  return formatter.dateTime(date, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function renderThreadMarkdown(options: {
  thread: ExportThreadRecord;
  rawMessages: unknown;
  visibleFiles: Map<string, Map<number, { originalName: string; sizeBytes: number }>>;
  preferences: RegionalPreferences;
  exportedAt?: Date;
}): string {
  const { thread, rawMessages, visibleFiles, preferences, exportedAt = new Date() } = options;
  const t = createApiTranslator(preferences.locale);
  const formatter = createApiFormatter(preferences);
  const title = redactChatText(thread.title).trim() || t("agentThreadExport.untitled");

  const sections: string[] = [
    `# ${title}`,
    "",
    `- **${t("agentThreadExport.exportedAt")}:** ${formatDateTime(exportedAt, formatter)} (${preferences.timezone})`,
    `- **${t("agentThreadExport.updatedAt")}:** ${formatDateTime(thread.updatedAt, formatter)} (${preferences.timezone})`,
    `- **${t("agentThreadExport.timeZone")}:** ${preferences.timezone}`,
  ];

  const blocks: string[] = [];
  if (Array.isArray(rawMessages)) {
    const toolMetadataByCallId = collectToolResultMetadata(rawMessages);
    for (const item of rawMessages) {
      if (!isRecord(item)) continue;
      const role = item.role;
      // Never export system prompts, raw tool payloads, or activity events.
      if (role !== "user" && role !== "assistant") continue;
      const message = item as RawTranscriptMessage;
      const text = extractText(message);
      const attachments = role === "user" ? extractUserAttachments(message, visibleFiles, t) : [];
      const sources =
        role === "assistant" ? extractAssistantSources(message, toolMetadataByCallId, t) : [];

      if (!text && attachments.length === 0 && sources.length === 0) continue;

      const heading =
        role === "user" ? t("agentThreadExport.roleUser") : t("agentThreadExport.roleAssistant");
      const lines: string[] = [`## ${heading}`];
      if (text) {
        lines.push("", text);
      }
      if (attachments.length > 0) {
        lines.push("", `**${t("agentThreadExport.attachmentsHeading")}**`);
        for (const entry of attachments) {
          lines.push(`- ${entry}`);
        }
      }
      if (sources.length > 0) {
        lines.push("", `**${t("agentThreadExport.sourcesHeading")}**`);
        for (const entry of sources) {
          lines.push(`- ${entry}`);
        }
      }
      blocks.push(lines.join("\n"));
    }
  }

  sections.push("", "---", "");
  if (blocks.length === 0) {
    sections.push(t("agentThreadExport.empty"));
  } else {
    sections.push(blocks.join("\n\n---\n\n"));
  }
  return `${sections.join("\n")}\n`;
}
