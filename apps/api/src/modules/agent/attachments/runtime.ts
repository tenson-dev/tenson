import { buffer } from "node:stream/consumers";

import {
  type AttachmentContext,
  type AttachmentSelection,
  type AttachmentOperations,
  ChatRejected,
} from "@workspace/agent/server";
import type { schema } from "@workspace/db";
import type { MessageAttachment } from "@workspace/shared";

import type { ApiRuntime } from "../../../lib/runtime";
import { hashToken } from "../../sessions/store";
import {
  bindMessageFiles,
  currentAttachmentActor,
  metadata,
  releaseMessageFiles,
  submissionFiles,
  visibleMessageFiles,
} from "./references";

const INLINE_CHARACTERS = 12_000;
const MAX_TEXT_BYTES = 4 * INLINE_CHARACTERS + 3; // Four UTF-8 bytes per code point plus an optional BOM.

function overBudget() {
  return new ChatRejected(400, { reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
}

export function createAttachmentOperations(
  runtime: ApiRuntime,
  authSecret: string,
): AttachmentOperations {
  const { db, objectStorage } = runtime;
  async function readText(file: schema.FileRow, signal: AbortSignal) {
    if (file.sizeBytes > MAX_TEXT_BYTES) throw overBudget();
    signal.throwIfAborted();
    const bytes = await buffer(
      await objectStorage.readObject(file.objectKey, { signal, maxBytes: MAX_TEXT_BYTES + 1 }),
    );
    if (bytes.length !== file.sizeBytes) throw new Error("Incomplete conversation attachment");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }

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
  return {
    fingerprint: (value) => hashToken(authSecret, "agent-message", value),
    async validate(input, signal) {
      const rows = await db.transaction((tx) => submissionFiles(tx, runtime, input, false));
      let remaining = INLINE_CHARACTERS;
      for (const file of rows) {
        remaining -= Array.from(await readText(file, signal)).length;
        if (remaining < 0) throw overBudget();
      }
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
    async read(input, signal) {
      const rows = await allowed(input);
      const materials = new Map<string, (MessageAttachment & { text: string })[]>();
      let remaining = INLINE_CHARACTERS;
      for (const { messageId, attachmentIds } of input.selections.toReversed()) {
        const entries = rows.get(messageId);
        if (!entries) continue;
        const documents = [];
        let characters = 0;
        for (const id of attachmentIds) {
          const file = entries.get(id);
          if (!file) continue;
          const text = await readText(file, signal);
          characters += Array.from(text).length;
          if (characters > remaining) break;
          documents.push({ ...metadata(file), text });
        }
        if (characters > remaining) break;
        remaining -= characters;
        materials.set(messageId, documents);
      }
      // The read can take time. Do not deliver material after a concurrent
      // revocation, even when the object was authorized at the start.
      signal.throwIfAborted();
      const permitted = await allowed(input);
      const { userId, sessionId, apiKeyId, ip } = input.auth;
      for (const { messageId, attachmentIds } of input.selections) {
        const documents =
          materials.get(messageId)?.filter((file) => permitted.get(messageId)?.has(file.fileId)) ??
          [];
        materials.set(messageId, documents);
        await runtime.agentAudit?.record({
          userId,
          sessionId,
          apiKeyId,
          ip,
          action: "agent:attachment:read",
          statusCode: documents.length === attachmentIds.length ? 200 : 403,
          durationMs: 0,
          payload: { meta: { threadId: input.threadId, messageId, attachmentIds } },
        });
      }
      return materials;
    },
  };
}
