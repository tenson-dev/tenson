import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ServiceException,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  DEFAULT_PRESIGNED_URL_TTL_SECONDS,
  type FileBizType,
  sanitizeFileName,
} from "@tenson/shared";
import { create as createContentDisposition } from "content-disposition";

export interface ObjectStorageConfig {
  readonly endpoint: string;
  readonly publicEndpoint?: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKey: string;
  readonly secretKey: string;
  readonly forcePathStyle: boolean;
}

export interface PresignedUploadRequest {
  readonly contentLength: number;
  readonly key: string;
  readonly contentType: string;
  readonly expiresInSeconds?: number;
}

export interface PresignedDownloadRequest {
  readonly key: string;
  readonly fileName: string;
  readonly contentType?: string;
  readonly expiresInSeconds?: number;
}

export type HeadObjectResult =
  | {
      readonly exists: true;
      readonly sizeBytes: number;
      readonly contentType: string | null;
      readonly eTag: string | null;
    }
  | {
      readonly exists: false;
    };

export interface UploadStreamRequest {
  readonly key: string;
  readonly body: Readable | Uint8Array | Buffer | string;
  readonly contentType: string;
}

export const DELETE_OBJECTS_BATCH_SIZE = 1000;

export interface ObjectDeletionResult {
  /** Keys outside this set have no deletion acknowledgement and must remain eligible for retry. */
  readonly confirmedKeys: ReadonlySet<string>;
  readonly deletedCount: number;
}

export interface ListedObject {
  key: string;
  sizeBytes: number;
  lastModified: Date;
}

export interface ObjectStorageClient {
  listObjects: (options: {
    continuationToken?: string;
    maxKeys: number;
    signal?: AbortSignal;
  }) => Promise<{ objects: ListedObject[]; nextToken?: string }>;
  readonly publicEndpoint?: string;
  readonly isConfigured: boolean;
  readonly bucket: string;
  checkBucket: (signal: AbortSignal) => Promise<void>;
  ensureBucketExists: () => Promise<void>;
  createPresignedUploadUrl: (request: PresignedUploadRequest) => Promise<string>;
  createPresignedDownloadUrl: (request: PresignedDownloadRequest) => Promise<string>;
  readObject: (
    key: string,
    options?: { maxBytes?: number; signal?: AbortSignal },
  ) => Promise<Readable>;
  headObject: (key: string, signal?: AbortSignal) => Promise<HeadObjectResult>;
  putObject: (request: {
    readonly signal?: AbortSignal;
    readonly key: string;
    readonly body: Uint8Array | Buffer | string;
    readonly contentType: string;
  }) => Promise<void>;
  uploadStream: (request: UploadStreamRequest) => Promise<void>;
  deleteObject: (key: string) => Promise<void>;
  deleteObjects: (
    keys: readonly string[],
    signal?: AbortSignal,
    onProgress?: (deletedCount: number) => void,
  ) => Promise<ObjectDeletionResult>;
  close: () => void;
}

const ASCII_PRINTABLE_RE = /[^\x20-\x7e]/g;

/**
 * Generates an unguessable, date-partitioned object key under the given business prefix.
 */
export function generateObjectKey(input: {
  readonly bizType: FileBizType;
  readonly extension: string;
  readonly now?: Date;
}): string {
  const date = input.now ?? new Date();
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const normalizedExt = input.extension.startsWith(".")
    ? input.extension.toLowerCase()
    : `.${input.extension.toLowerCase()}`;
  return `${input.bizType}/${year}/${month}/${day}/${randomUUID()}${normalizedExt}`;
}

/**
 * Builds an RFC 6266 / 5987 safe `Content-Disposition: attachment` header value preserving Unicode filenames.
 */
export function buildAttachmentContentDisposition(fileName: string): string {
  const safe = sanitizeFileName(fileName);
  const asciiFallback = safe.replace(ASCII_PRINTABLE_RE, "_").replace(/["\\]/g, "_") || "file";
  return createContentDisposition(safe, {
    type: "attachment",
    fallback: asciiFallback,
  });
}

function isS3NotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const s3Err = error as Partial<S3ServiceException> & {
    $metadata?: { httpStatusCode?: number };
    Code?: string;
  };
  if (s3Err.$metadata?.httpStatusCode === 404) {
    return true;
  }
  const name = s3Err.name ?? s3Err.Code ?? "";
  return name === "NotFound" || name === "NoSuchKey" || name === "NoSuchBucket";
}

function isBucketAlreadyOwnedError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const s3Err = error as Partial<S3ServiceException> & {
    $metadata?: { httpStatusCode?: number };
    Code?: string;
  };
  const name = s3Err.name ?? s3Err.Code ?? "";
  return (
    name === "BucketAlreadyOwnedByYou" ||
    name === "BucketAlreadyExists" ||
    s3Err.$metadata?.httpStatusCode === 409
  );
}

/**
 * Creates an AWS SDK v3 S3-compatible object storage client targeting RustFS, OSS, R2, or AWS S3.
 * Disables automatic CRC32 checksum injection on presigned URLs (`WHEN_REQUIRED`) so browsers and
 * S3-compatible gateways accept direct PUT uploads without checksum header mismatches.
 */
export function createS3ObjectStorageClient(config: ObjectStorageConfig): ObjectStorageClient {
  const createClient = (endpoint: string) =>
    new S3Client({
      endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });

  const client = createClient(config.endpoint);
  // The host is part of the signature. Rewriting an internal URL after signing invalidates it.
  const signer = config.publicEndpoint ? createClient(config.publicEndpoint) : client;
  const bucket = config.bucket;

  return {
    isConfigured: true,
    publicEndpoint: config.publicEndpoint,
    bucket,

    async listObjects({ continuationToken, maxKeys, signal }) {
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          ContinuationToken: continuationToken,
          MaxKeys: maxKeys,
        }),
        { abortSignal: signal },
      );
      // Missing metadata cannot establish the grace period or a complete inventory.
      if (
        page.IsTruncated &&
        (!page.NextContinuationToken || page.NextContinuationToken === continuationToken)
      )
        throw new Error("Invalid S3 continuation token");
      const objects = (page.Contents ?? []).map(({ Key, Size, LastModified }) => {
        if (!Key || Size === undefined || !LastModified || !Number.isFinite(LastModified.getTime()))
          throw new Error("Incomplete S3 listing");
        return { key: Key, sizeBytes: Size, lastModified: LastModified };
      });
      return { objects, nextToken: page.NextContinuationToken };
    },

    async checkBucket(signal) {
      await client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: signal });
    },

    async ensureBucketExists(): Promise<void> {
      try {
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch (error) {
        if (!isS3NotFoundError(error)) {
          throw error;
        }
        try {
          await client.send(new CreateBucketCommand({ Bucket: bucket }));
        } catch (createError) {
          if (!isBucketAlreadyOwnedError(createError)) {
            throw createError;
          }
        }
      }
    },

    async createPresignedUploadUrl(request: PresignedUploadRequest): Promise<string> {
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: request.key,
        ContentType: request.contentType,
        ContentLength: request.contentLength,
        // A still-valid URL must never replace bytes that passed confirmation or scanning.
        IfNoneMatch: "*",
      });
      return getSignedUrl(signer, command, {
        signableHeaders: new Set(["content-length", "content-type", "if-none-match"]),
        expiresIn: request.expiresInSeconds ?? DEFAULT_PRESIGNED_URL_TTL_SECONDS,
      });
    },

    async createPresignedDownloadUrl(request: PresignedDownloadRequest): Promise<string> {
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: request.key,
        ResponseContentDisposition: buildAttachmentContentDisposition(request.fileName),
        ...(request.contentType ? { ResponseContentType: request.contentType } : {}),
      });
      return getSignedUrl(signer, command, {
        expiresIn: request.expiresInSeconds ?? DEFAULT_PRESIGNED_URL_TTL_SECONDS,
      });
    },

    async readObject(key, { maxBytes, signal } = {}) {
      const { Body } = await client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          Range: maxBytes === undefined ? undefined : `bytes=0-${maxBytes - 1}`,
        }),
        { abortSignal: signal },
      );
      if (!(Body instanceof Readable)) throw new Error("S3 did not return an object stream");
      return Body;
    },

    async headObject(key, signal): Promise<HeadObjectResult> {
      try {
        const output = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
          abortSignal: signal,
        });
        return {
          exists: true,
          sizeBytes: typeof output.ContentLength === "number" ? output.ContentLength : 0,
          contentType: output.ContentType ?? null,
          eTag: output.ETag ?? null,
        };
      } catch (error) {
        if (isS3NotFoundError(error)) {
          return { exists: false };
        }
        throw error;
      }
    },

    async putObject(request): Promise<void> {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: request.key,
          Body: request.body,
          ContentType: request.contentType,
        }),
        { abortSignal: request.signal },
      );
    },

    async uploadStream(request: UploadStreamRequest): Promise<void> {
      const upload = new Upload({
        client,
        params: {
          Bucket: bucket,
          Key: request.key,
          Body: request.body,
          ContentType: request.contentType,
        },
      });
      await upload.done();
    },

    async deleteObject(key: string): Promise<void> {
      // S3 acknowledges an absent key. A missing bucket is a failed compensation.
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },

    async deleteObjects(
      keys: readonly string[],
      signal?: AbortSignal,
      onProgress?: (deletedCount: number) => void,
    ): Promise<ObjectDeletionResult> {
      const confirmedKeys = new Set<string>();
      let deletedCount = 0;
      for (let i = 0; i < keys.length; i += DELETE_OBJECTS_BATCH_SIZE) {
        signal?.throwIfAborted();
        const output = await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: {
              Objects: keys.slice(i, i + DELETE_OBJECTS_BATCH_SIZE).map((Key) => ({ Key })),
              Quiet: false,
            },
          }),
          { abortSignal: signal },
        );
        for (const { Key } of output.Deleted ?? []) {
          if (Key) {
            confirmedKeys.add(Key);
            deletedCount++;
          }
        }
        for (const { Key, Code } of output.Errors ?? []) {
          if (Key && Code === "NoSuchKey") confirmedKeys.add(Key);
        }
        onProgress?.(deletedCount);
      }
      return { confirmedKeys, deletedCount };
    },

    close(): void {
      if (signer !== client) signer.destroy();
      client.destroy();
    },
  };
}

/**
 * Fallback storage client used when tests or dev invocations omit S3 configuration.
 * Fails loudly only when an actual storage operation is attempted.
 */
export function createUnconfiguredObjectStorageClient(): ObjectStorageClient {
  const notConfigured = (): never => {
    throw new Error(
      "Object storage client is not configured. Provide S3_* environment variables or inject objectStorage.",
    );
  };

  return {
    isConfigured: false,
    bucket: "",
    checkBucket: notConfigured,
    ensureBucketExists: notConfigured,
    createPresignedUploadUrl: notConfigured,
    createPresignedDownloadUrl: notConfigured,
    readObject: notConfigured,
    listObjects: notConfigured,
    headObject: notConfigured,
    putObject: notConfigured,
    uploadStream: notConfigured,
    deleteObject: notConfigured,
    deleteObjects: notConfigured,
    close: () => {},
  };
}
