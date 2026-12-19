import {
  type AttachmentContext,
  type AttachmentMaterial,
  type AttachmentSelection,
  type AttachmentOperations,
  ChatRejected,
  documentTokens,
  redactChatText,
} from "@workspace/agent/server";
import type { schema } from "@workspace/db";
import type { InvalidAttachment } from "@workspace/shared";

import type { ApiRuntime } from "../../../lib/runtime";
import { hashToken } from "../../sessions/store";
import {
  DocumentError,
  INLINE_CHARACTERS,
  initialTexts,
  queryDocument,
  readDocument,
} from "./documents";
import {
  bindMessageFiles,
  currentAttachmentActor,
  metadata,
  rejectInvalid,
  releaseMessageFiles,
  submissionFiles,
  visibleMessageFiles,
} from "./references";

function overBudget() {
  return new ChatRejected(400, { reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
}

export function createAttachmentOperations(
  runtime: ApiRuntime,
  authSecret: string,
): AttachmentOperations {
  const { db, objectStorage } = runtime;
  async function allowed(input: AttachmentContext & { selections: AttachmentSelection[] }) {
    if (!input.selections.length || !runtime.fileStorage.isConfigured)
      return new Map<string, Map<number, schema.FileRow>>();
    return db.transaction(async (tx) => {
      const actor = await currentAttachmentActor(tx, runtime, input.auth);
      if (!actor) return new Map<string, Map<number, schema.FileRow>>();
      return visibleMessageFiles(
        tx,
        actor,
        { ...input, apiKeyId: input.auth.apiKeyId, enableDemoModules: runtime.enableDemoModules },
        input.selections,
      );
    });
  }
  async function audit(
    input: AttachmentContext,
    selection: { messageId?: string; attachmentIds: number[] },
    statusCode: number,
  ) {
    const { userId, sessionId, apiKeyId, ip, agentRun } = input.auth;
    await runtime.agentAudit?.record({
      userId,
      sessionId,
      apiKeyId,
      ip,
      action: "agent:attachment:read",
      statusCode,
      durationMs: 0,
      payload: {
        meta: {
          threadId: input.threadId,
          ...selection,
          runId: agentRun?.runId,
          traceId: agentRun?.traceId,
        },
      },
    });
  }
  async function materialize(files: schema.FileRow[], signal: AbortSignal) {
    const documents = [];
    const invalid: InvalidAttachment[] = [];
    for (const file of files) {
      try {
        documents.push(await readDocument(objectStorage, file, signal, INLINE_CHARACTERS));
      } catch (error) {
        if (!(error instanceof DocumentError)) throw error;
        invalid.push({ fileId: file.id, code: error.code });
      }
    }
    rejectInvalid(invalid);
    const texts = initialTexts(documents);
    if (!texts) throw overBudget();
    return files.map((file, index) => ({ ...metadata(file), text: texts[index]! }));
  }
  return {
    fingerprint: (value) => hashToken(authSecret, "agent-message", value),
    async validate(input, signal) {
      const rows = await db.transaction((tx) => submissionFiles(tx, runtime, input, false));
      return documentTokens(await materialize(rows, signal), redactChatText);
    },
    bind: (tx, input) => bindMessageFiles(tx, runtime, input),
    release: releaseMessageFiles,
    async visible(input) {
      const rows = await allowed(input);
      return new Map(
        Array.from(rows, ([messageId, entries]) => [
          messageId,
          new Map(Array.from(entries, ([fileId, file]) => [fileId, metadata(file)])),
        ]),
      );
    },
    async query(input, signal) {
      const { messageId, query, maxCharacters } = input;
      if (!messageId) {
        await audit(input, { attachmentIds: [query.fileId] }, 403);
        return;
      }
      const selection = { messageId, attachmentIds: [query.fileId] };
      const current = async () =>
        (await allowed({ ...input, selections: [selection] })).get(messageId)?.get(query.fileId);
      const file = await current();
      if (file) {
        try {
          const result = await queryDocument(objectStorage, file, signal, query, maxCharacters);
          signal.throwIfAborted();
          if (await current()) {
            await audit(input, selection, 200);
            return result;
          }
        } catch (error) {
          await audit(input, selection, error instanceof DocumentError ? 400 : 500);
          signal.throwIfAborted();
          if (error instanceof DocumentError)
            return {
              text: "",
              location: { status: "invalid", unit: "file", positions: [], complete: false },
            };
          throw new Error("Document reading failed");
        }
      }
      await audit(input, selection, 403);
    },
    async read(input, signal) {
      const rows = await allowed(input);
      const materials = new Map<string, AttachmentMaterial[]>();
      let remaining = INLINE_CHARACTERS;
      for (const { messageId, attachmentIds } of input.selections.toReversed()) {
        const entries = rows.get(messageId);
        if (!entries) continue;
        const files = attachmentIds.flatMap((id) => entries.get(id) ?? []);
        const documents = await materialize(files, signal);
        const characters = documents.reduce((sum, item) => sum + item.text.length, 0);
        if (characters > remaining) {
          await audit(input, { messageId, attachmentIds }, 200);
          break;
        }
        remaining -= characters;
        materials.set(messageId, documents);
      }
      // The read can take time. Do not deliver material after a concurrent
      // revocation, even when the object was authorized at the start.
      signal.throwIfAborted();
      const permitted = await allowed(input);
      for (const { messageId, attachmentIds } of input.selections) {
        if (!materials.has(messageId) && rows.has(messageId)) continue;
        const documents =
          materials.get(messageId)?.filter((file) => permitted.get(messageId)?.has(file.fileId)) ??
          [];
        materials.set(messageId, documents);
        await audit(
          input,
          { messageId, attachmentIds },
          documents.length === attachmentIds.length ? 200 : 403,
        );
      }
      return materials;
    },
  };
}
