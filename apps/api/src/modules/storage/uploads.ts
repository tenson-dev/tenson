import type { Readable } from "node:stream";

import type { DatabaseTransaction, DbSelectable, schema } from "@tenson/db";
import {
  type AuthzSnapshot,
  type FileBizType,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  type validateUploadFileMeta,
} from "@tenson/shared";
import type { SQL } from "drizzle-orm";

import type { PresignUploadBody } from "./schema";

export type CreatePresignedUploadInput =
  | Readonly<PresignUploadBody>
  | Readonly<
      Omit<PresignUploadBody, "bizType"> & {
        bizType: DraftBizType;
        draft: DraftScope;
      }
    >;

export type CreateManagedFileFromStreamInput = {
  readonly originalName: string;
  readonly mimeType: string;
  readonly extension: string;
  readonly deptId: number;
  readonly createdBy: string;
  readonly expiresAt: Date;
  readonly body: Readable | Uint8Array | Buffer;
} & (
  | { readonly bizType: typeof FILE_BIZ_TYPES.EXPORT_ARTIFACT }
  | { readonly bizType: typeof FILE_BIZ_TYPES.IMPORT_ERROR_REPORT; readonly importModule: string }
  | { readonly bizType: typeof FILE_BIZ_TYPES.IMPORT_SOURCE; readonly importModule: string }
);

// Only domain uploads need a credential boundary. Resolve it again under the File lock.
export interface DraftScope {
  filter(db: DbSelectable, actor: AuthzSnapshot): SQL;
  reserve(tx: DatabaseTransaction, fileId: number): Promise<void>;
}

export type DraftBizType = Exclude<
  FileBizType,
  PresignUploadBody["bizType"] | CreateManagedFileFromStreamInput["bizType"]
>;

export interface DraftPolicy {
  limits(
    deploymentLimit: number,
  ): Pick<Parameters<typeof validateUploadFileMeta>[0], "maxSizeBytes" | "allowedMimeExtensions">;
  isText(mimeType: string): boolean;
  acceptsText(text: string): boolean;
  needsInspection(mimeType: string): boolean;
  onRelease(tx: DatabaseTransaction, file: schema.FileRow): Promise<void>;
}

// Private drafts retain the original upload deadline until first use (ADR-0016).
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

// Both immediate confirmation and a clean scan start the same source-based retention policy.
export function releasedUploadState(file: Pick<schema.FileRow, "bizType" | "expiresAt">) {
  return {
    status: FILE_STATUSES.READY,
    expiresAt: file.bizType === FILE_BIZ_TYPES.STANDALONE ? null : file.expiresAt,
  };
}
