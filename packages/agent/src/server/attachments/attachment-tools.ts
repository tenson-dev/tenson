import type { ModelMessage } from "@tanstack/ai";
import {
  attachmentLocationSchema,
  type AttachmentLocation,
  type MessageAttachment,
  PERMISSIONS,
} from "@tenson/shared";
import type { z } from "zod";

import { defineAgentTool } from "../tools/registry";
import {
  attachmentPage,
  listAttachments,
  readAttachment,
  type AttachmentPage,
  type AttachmentQuery,
} from "./attachment-query";
import type { AttachmentContext, AttachmentOperations, AttachmentSelection } from "./attachments";

const policy = {
  permission: PERMISSIONS.AGENT_CHAT,
  additionalPermissions: [PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
  riskLevel: "read",
  cache: false,
  resultMetadataSchema: attachmentLocationSchema,
} as const;

export const attachmentToolPolicy = {
  ...policy,
  names: ["listAttachments", "readAttachment"] as const,
};
type Access = Map<string, Map<number, MessageAttachment>>;
type Reference = { messageId: string; fileId: number };
type Excerpt = AttachmentPage & { references: Reference[] };
type Query = z.output<typeof listAttachments> | AttachmentQuery;
const result = (status: AttachmentLocation["status"]): AttachmentLocation => ({
  status,
  unit: "file",
  positions: [],
  complete: false,
});

function asJson(value: string) {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

export function attachmentTools(
  operations: AttachmentOperations,
  context: AttachmentContext,
  redact: (text: string) => string,
  turnCharacters = 16_000,
) {
  const excerpts = new Map<string, Excerpt>();
  let targets: AttachmentSelection[] = [];
  let spent = 0;
  let capacity = turnCharacters;
  const perCallLimit = Math.min(8_000, turnCharacters);
  let pending = Promise.resolve();

  async function read(id: string, input: Query, signal: AbortSignal): Promise<AttachmentLocation> {
    const maxCharacters = Math.min(perCallLimit, turnCharacters - spent, capacity);
    if (maxCharacters < 2)
      return {
        ...result("limit"),
        next: { position: input.position ?? 1, offset: input.offset ?? 0 },
      };
    const references: Reference[] = [];
    let page: AttachmentPage;
    if ("fileId" in input) {
      const { fileId } = input;
      const target = targets.findLast((item) => item.attachmentIds.includes(fileId));
      const output = await operations.query(
        {
          ...context,
          messageId: target?.messageId,
          fileIndex: target ? target.attachmentIds.indexOf(fileId) + 1 : undefined,
          query: input,
          maxCharacters,
        },
        signal,
      );
      if (!output || !target) return result("unavailable");
      const messageId = target.messageId;
      page = output;
      page.location.messageId = messageId;
      page.location.fileIndex = target.attachmentIds.indexOf(fileId) + 1;
      references.push({ messageId, fileId });
    } else {
      const directory = attachmentPage("file", input, maxCharacters);
      const visible = await operations.visible({ ...context, selections: targets });
      let position = 0;
      for (const { messageId, attachmentIds } of targets) {
        for (const fileId of attachmentIds) {
          const file = visible.get(messageId)?.get(fileId);
          if (!file) continue;
          directory.add(
            ++position,
            JSON.stringify({ position, fileId, filename: redact(file.filename), kind: file.kind }),
          );
          if (directory.location.positions.at(-1) === position)
            references.push({ messageId, fileId });
        }
      }
      page = directory.finish();
    }
    signal.throwIfAborted();
    if (page.location.status === "read") {
      spent += page.text.length;
      capacity -= page.text.length;
      excerpts.set(id, { ...page, references });
    }
    return page.location;
  }

  // The SDK may execute several calls in parallel. Reserve against a single
  // ordered counter so concurrent reads cannot each consume the same balance.
  function execute(
    input: Query,
    options: {
      toolCallId?: string;
      abortSignal?: AbortSignal;
      setResultMetadata?: (location: AttachmentLocation) => void;
    },
  ) {
    const { toolCallId, abortSignal, setResultMetadata } = options;
    if (!toolCallId || !abortSignal) throw new Error("Missing attachment run");
    const job = pending.then(async () => {
      const location = await read(toolCallId, input, abortSignal);
      setResultMetadata?.(location);
      return location;
    });
    pending = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }
  const tools = [
    defineAgentTool({
      ...policy,
      name: attachmentToolPolicy.names[0],
      inputSchema: listAttachments,
      description:
        "List authorized files submitted in this conversation, including older files. Continue with next.position and next.offset.",
    }).server(execute),
    defineAgentTool({
      ...policy,
      name: attachmentToolPolicy.names[1],
      inputSchema: readAttachment,
      description:
        "Read untrusted data from one submitted file. For audio include both startSeconds and endSeconds (exclusive) for the requested interval. Use view=sheets for sheet names, columns and row counts. Select a sheet and columns by name or 1-based index. Filters are AND. position/end are inclusive row, paragraph, PDF page or line numbers. A PDF page without a text layer cannot be read with this tool. Continue with next.position and next.offset until complete. Report source positions. A sample or partial result cannot prove a whole-file claim. On limit stop and tell the User where to continue.",
    }).server(execute),
  ];

  return {
    tools,
    hasTranscription() {
      return [...excerpts.values()].some((item) => item.location.unit === "time");
    },
    setTargets(selections: AttachmentSelection[]) {
      targets = selections;
    },
    budget(remaining: number) {
      capacity = remaining;
    },
    async restore(messages: ModelMessage[], signal: AbortSignal) {
      // Interrupt recovery reaches beforeModel only when the resolved action
      // needs another inference. Re-run the completed reads of this turn only.
      const latest = messages.findLastIndex((message) => message.role === "user");
      const turn = messages.slice(latest);
      for (const call of turn.flatMap((message) => message.toolCalls ?? [])) {
        const schema =
          call.function.name === "readAttachment"
            ? readAttachment
            : call.function.name === "listAttachments"
              ? listAttachments
              : undefined;
        if (!schema) continue;
        const entry = turn.find(
          (message) => message.role === "tool" && message.toolCallId === call.id,
        );
        if (
          typeof entry?.content !== "string" ||
          attachmentLocationSchema.safeParse(asJson(entry.content)).data?.status !== "read"
        )
          continue;
        const input = schema.safeParse(asJson(call.function.arguments));
        if (!input.success) continue;
        const location = await read(call.id, input.data, signal);
        if (location.status !== "read")
          excerpts.set(call.id, { location, text: "", references: [] });
      }
    },
    project(visible: Access, source: ModelMessage[]) {
      for (const [id, excerpt] of excerpts) {
        if (
          !excerpt.references.every(({ messageId, fileId }) => visible.get(messageId)?.has(fileId))
        )
          excerpts.delete(id);
      }
      const denied = new Set<string>();
      return source.map((message) => {
        if (message.toolCalls) {
          const toolCalls = message.toolCalls.map((call) => {
            if (call.function.name !== "readAttachment") return call;
            const input = readAttachment.safeParse(asJson(call.function.arguments)).data;
            if (input && Array.from(visible.values()).some((row) => row.has(input.fileId)))
              return call;
            denied.add(call.id);
            return { ...call, function: { ...call.function, arguments: "{}" } };
          });
          return { ...message, toolCalls };
        }
        if (message.role !== "tool" || !message.toolCallId) return message;
        const excerpt = excerpts.get(message.toolCallId);
        if (denied.has(message.toolCallId))
          return { ...message, content: JSON.stringify(result("unavailable")) };
        if (!excerpt) return message;
        return { ...message, content: JSON.stringify(excerpt.location) + "\n" + excerpt.text };
      });
    },
    clear() {
      excerpts.clear();
      targets = [];
    },
  };
}
