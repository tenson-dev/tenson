import { Readable } from "node:stream";
import { buffer as streamToBuffer } from "node:stream/consumers";

import { DEFAULT_PRESIGNED_URL_TTL_SECONDS } from "@tenson/shared";

import type {
  HeadObjectResult,
  ObjectStorageClient,
  PresignedDownloadRequest,
  PresignedUploadRequest,
  UploadStreamRequest,
} from "../../src/modules/storage/transport/s3";

export interface StoredInMemoryObject {
  readonly lastModified: Date;
  readonly body: Buffer;
  readonly contentType: string;
}

export interface InMemoryObjectStorageClient extends ObjectStorageClient {
  readonly objects: ReadonlyMap<string, StoredInMemoryObject>;
  getStoredObject: (key: string) => StoredInMemoryObject | undefined;
  clear: () => void;
}

async function toBuffer(body: Readable | Uint8Array | Buffer | string): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  return streamToBuffer(body);
}

/**
 * Second concrete adapter at the `ObjectStorageClient` seam for fast deterministic unit and
 * domain integration tests without requiring a Docker RustFS container on every test file.
 */
export function createInMemoryObjectStorageClient(options?: {
  readonly bucket?: string;
  readonly now?: () => Date;
  readonly baseUrl?: string;
}): InMemoryObjectStorageClient {
  const bucket = options?.bucket ?? "memory-test-bucket";
  const baseUrl = (options?.baseUrl ?? "http://memory-storage.local").replace(/\/+$/, "");
  const store = new Map<string, StoredInMemoryObject>();

  return {
    isConfigured: true,
    async listObjects({ continuationToken, maxKeys, signal }) {
      signal?.throwIfAborted();
      const keys = Array.from(store.keys())
        .filter((key) => continuationToken === undefined || key > continuationToken)
        .sort();
      const objects = keys.slice(0, maxKeys).map((key) => {
        const { body, lastModified } = store.get(key)!;
        return { key, sizeBytes: body.length, lastModified };
      });
      return { objects, nextToken: keys.length > maxKeys ? objects.at(-1)?.key : undefined };
    },
    async checkBucket() {},
    bucket,
    objects: store,

    getStoredObject(key: string) {
      return store.get(key);
    },

    clear() {
      store.clear();
    },

    async ensureBucketExists() {
      // No-op for in-memory bucket
    },

    async createPresignedUploadUrl(request: PresignedUploadRequest) {
      const ttl = request.expiresInSeconds ?? DEFAULT_PRESIGNED_URL_TTL_SECONDS;
      return `${baseUrl}/${encodeURIComponent(bucket)}/${encodeURIComponent(request.key)}?op=put&ttl=${ttl}`;
    },

    async createPresignedDownloadUrl(request: PresignedDownloadRequest) {
      const ttl = request.expiresInSeconds ?? DEFAULT_PRESIGNED_URL_TTL_SECONDS;
      return `${baseUrl}/${encodeURIComponent(bucket)}/${encodeURIComponent(request.key)}?op=get&ttl=${ttl}&fileName=${encodeURIComponent(request.fileName)}`;
    },

    async readObject(key, { maxBytes, signal } = {}) {
      signal?.throwIfAborted();
      const entry = store.get(key);
      if (!entry) throw new Error("Object not found");
      return Readable.from(entry.body.subarray(0, maxBytes));
    },

    async headObject(key: string): Promise<HeadObjectResult> {
      const entry = store.get(key);
      if (!entry) {
        return { exists: false };
      }
      return {
        exists: true,
        sizeBytes: entry.body.byteLength,
        contentType: entry.contentType,
        eTag: `"mem-${entry.body.byteLength}"`,
      };
    },

    async putObject(request) {
      const buf = await toBuffer(request.body);
      store.set(request.key, {
        body: buf,
        contentType: request.contentType,
        lastModified: options?.now?.() ?? new Date(),
      });
    },

    async uploadStream(request: UploadStreamRequest) {
      const buf = await toBuffer(request.body);
      store.set(request.key, {
        body: buf,
        contentType: request.contentType,
        lastModified: options?.now?.() ?? new Date(),
      });
    },

    async deleteObject(key: string) {
      store.delete(key);
    },

    async deleteObjects(
      keys: readonly string[],
      signal?: AbortSignal,
      onProgress?: (deletedCount: number) => void,
    ) {
      signal?.throwIfAborted();
      let deleted = 0;
      for (const key of keys) {
        if (store.delete(key)) {
          deleted += 1;
        }
      }
      onProgress?.(deleted);
      return { confirmedKeys: new Set(keys), deletedCount: deleted };
    },

    close() {
      store.clear();
    },
  };
}
