import type { Database, DatabaseTransaction, DbSelectable, schema } from "@tenson/db";
import type { SQL } from "drizzle-orm";

import type { AttachmentRegistry } from "../attachments/references";
import type { ObjectStorageClient } from "./transport/s3";
import type { DraftBizType, DraftPolicy } from "./uploads";

// Auxiliary objects may belong to any File source, including Standalone Files.
export interface FileResourceContributor {
  readonly occupiedBytes: SQL;
  blocksCleanup(db: DbSelectable): SQL;
  purge(db: Database, storage: ObjectStorageClient, now: Date, signal?: AbortSignal): Promise<void>;
  onRetire(tx: DatabaseTransaction, files: Pick<schema.FileRow, "id" | "bizType">[]): Promise<void>;
}

export interface StorageExtensions {
  readonly references: AttachmentRegistry;
  readonly drafts: Readonly<Record<DraftBizType, DraftPolicy>>;
  readonly resources: readonly FileResourceContributor[];
}
