import { randomUUID } from "node:crypto";
import { buffer } from "node:stream/consumers";

import {
  resolveBlobRange,
  type ArtifactRecord,
  type ArtifactStore,
  type BlobRecord,
  type BlobStore,
  type GenerationRunRecord,
  type GenerationRunStore,
  type SessionIndexEntry,
  type SessionIndexStore,
} from "@tanstack/ai-persistence";
import type { Database } from "@workspace/db";
import { z } from "zod";

import { checkpoints } from "./checkpoints";
import type { BlobStorage } from "./persistence";

function utf8(a: string, b: string) {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}
const cursorSchema = z.object({ updatedAt: z.number(), threadId: z.string() });
function sessionOrder(
  a: Pick<SessionIndexEntry, "threadId" | "updatedAt">,
  b: Pick<SessionIndexEntry, "threadId" | "updatedAt">,
) {
  return b.updatedAt - a.updatedAt || utf8(a.threadId, b.threadId);
}

export function sessionIndex(db: Database, scope: string): SessionIndexStore {
  const bucket = (tenant = "") => checkpoints<SessionIndexEntry>(db, scope, `sessions:${tenant}`);
  return {
    async get({ tenantId, threadId }) {
      return (await bucket(tenantId).get(threadId)) ?? undefined;
    },
    async getVersioned({ tenantId, threadId }) {
      const row = await bucket(tenantId).versioned(threadId);
      if (row) return { entry: row.value, revision: row.revision };
    },
    upsert: (entry) => bucket(entry.tenantId).set(entry.threadId, entry),
    upsertIf: ({ entry, revision }) =>
      bucket(entry.tenantId).setIf(entry.threadId, entry, revision),
    delete: ({ tenantId, threadId }) => bucket(tenantId).delete(threadId),
    async list({
      tenantId,
      cursor,
      limit,
      harness,
      parentThreadId,
      memberId,
      metadata,
      search,
      withArchived,
    } = {}) {
      const after = cursor ? cursorSchema.parse(JSON.parse(cursor)) : undefined;
      const matching = (await bucket(tenantId).all())
        .filter(
          (row) =>
            (!after || sessionOrder(row, after) > 0) &&
            (withArchived || !row.archived) &&
            (harness === undefined || row.harness === harness) &&
            (parentThreadId === undefined || (row.parentThreadId ?? null) === parentThreadId) &&
            (memberId === undefined || row.members.some((member) => member.userId === memberId)) &&
            (search === undefined || row.title?.toLowerCase().includes(search.toLowerCase())) &&
            Object.entries(metadata ?? {}).every(([key, value]) => row.metadata?.[key] === value),
        )
        .sort(sessionOrder);
      const entries = matching.slice(0, limit);
      const last = entries.at(-1);
      if (last && entries.length < matching.length)
        return {
          entries,
          truncated: true,
          cursor: JSON.stringify({ updatedAt: last.updatedAt, threadId: last.threadId }),
        };
      return { entries };
    },
  };
}

export function generationStores(db: Database, scope: string) {
  const runs = checkpoints<GenerationRunRecord>(db, scope, "generation");
  const generationRuns: GenerationRunStore = {
    get: (id) => runs.get(id),
    async createOrResume(input) {
      const row = { ...input, status: input.status ?? "running" };
      if ((await runs.setIf(input.runId, row, null)).ok) return row;
      return (await runs.get(input.runId))!;
    },
    async update(id, patch) {
      if (await runs.get(id))
        await runs.change(id, (row) => ({ value: { ...row!, ...patch }, result: undefined }));
    },
    async findLatestForThread(id) {
      return (
        (await runs.all())
          .filter((run) => run.threadId === id)
          .sort((a, b) => b.startedAt - a.startedAt)[0] ?? null
      );
    },
  };
  const records = checkpoints<ArtifactRecord>(db, scope, "artifacts");
  const sorted = async () =>
    (await records.all()).sort(
      (a, b) => a.createdAt - b.createdAt || utf8(a.artifactId, b.artifactId),
    );
  const artifacts: ArtifactStore = {
    save: (record) => records.set(record.artifactId, record),
    get: (id) => records.get(id),
    delete: (id) => records.delete(id),
    list: async (id) => (await sorted()).filter((row) => row.runId === id),
    listForThread: async (id) => (await sorted()).filter((row) => row.threadId === id),
    async deleteForRun(id) {
      for (const row of await artifacts.list(id)) await records.delete(row.artifactId);
    },
  };
  return { generationRuns, artifacts };
}

// Always address objects by a generated identifier, never by a caller-provided key.
export function blobStore(
  db: Database,
  scope: string,
  storage: Pick<BlobStorage, "putObject" | "readObject">,
  removeBlob: BlobStorage["deleteObject"],
): BlobStore {
  const records = checkpoints<BlobRecord>(db, scope, "objects");
  const path = (etag: string) => `agent/blobs/${etag}`;
  return {
    head: (key) => records.get(key),
    async put(key, body, options) {
      const bytes = ArrayBuffer.isView(body)
        ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        : new Uint8Array(await new Response(body).arrayBuffer());
      const contentType = options?.contentType ?? (body instanceof Blob ? body.type : undefined);
      const etag = randomUUID();
      const now = Date.now();
      const record = {
        key,
        etag,
        contentType,
        customMetadata: options?.customMetadata,
        size: bytes.byteLength,
        updatedAt: now,
        createdAt: now,
      };
      await storage.putObject({
        key: path(etag),
        body: bytes,
        contentType: contentType || "application/octet-stream",
      });
      let previous;
      try {
        previous = await records.change(key, (old) => {
          record.createdAt = old?.createdAt ?? now;
          return { value: record, result: old?.etag };
        });
      } catch (error) {
        await removeBlob(path(etag));
        throw error;
      }
      if (previous) await removeBlob(path(previous));
      return record;
    },
    async get(key, options) {
      const record = await records.get(key);
      if (!record) return null;
      const bytes = await buffer(await storage.readObject(path(record.etag!)));
      const range = options?.range ? resolveBlobRange(bytes.byteLength, options.range) : undefined;
      const blob = new Blob([
        new Uint8Array(range ? bytes.subarray(range.offset, range.offset + range.length) : bytes),
      ]);
      return {
        ...record,
        range,
        body: blob.stream(),
        arrayBuffer: () => blob.arrayBuffer(),
        text: () => blob.text(),
      };
    },
    async delete(key) {
      const record = await records.get(key);
      if (!record) return;
      await records.delete(key);
      await removeBlob(path(record.etag!));
    },
    async list({ cursor, limit, prefix = "" } = {}) {
      const matches = (await records.all())
        .filter((row) => row.key.startsWith(prefix) && (cursor === undefined || row.key > cursor))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const objects = matches.slice(0, limit);
      const truncated = objects.length > 0 && objects.length < matches.length;
      return { objects, truncated, ...(truncated && { cursor: objects.at(-1)!.key }) };
    },
  };
}
