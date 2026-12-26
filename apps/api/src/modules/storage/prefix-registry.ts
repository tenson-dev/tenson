import { type Database, schema } from "@tenson/db";
import { FILE_BIZ_TYPE_VALUES, FILE_STATUSES } from "@tenson/shared";
import { and, inArray, isNotNull, ne, sql } from "drizzle-orm";

import type { ListedObject } from "./s3";

type Lookup = (keys: string[]) => Promise<ReadonlySet<string>>;
export type StoragePrefix = { prefix: string; owners: Lookup | "retained" };

export class StoragePrefixRegistry {
  private readonly rules: StoragePrefix[] = [];

  constructor(private readonly archivePrefix?: string) {}

  register(rule: StoragePrefix) {
    if (!rule.prefix.endsWith("/") || this.rules.some((r) => r.prefix === rule.prefix))
      throw new Error("Storage prefixes must be unique and end with /");
    this.rules.push(rule);
    this.rules.sort((a, b) => b.prefix.length - a.prefix.length);
  }

  async classify(objects: ListedObject[], startedAt: Date) {
    const groups = Map.groupBy(objects, (object) =>
      this.archivePrefix && object.key.startsWith(this.archivePrefix)
        ? ("retained" as const)
        : this.rules.find((rule) => object.key.startsWith(rule.prefix))?.owners,
    );
    const categories = new Map<string, (typeof schema.storageObjectCategories)[number]>();
    const cutoff = startedAt.getTime() - 86_400_000;
    for (const [lookup, group] of groups) {
      if (typeof lookup !== "function") {
        for (const { key } of group) categories.set(key, lookup ?? "unmanaged");
        continue;
      }
      const owned = await lookup(group.map((item) => item.key));
      for (const { key, lastModified } of group) {
        const unowned = lastModified.getTime() > cutoff ? "grace_period" : "orphan";
        categories.set(key, owned.has(key) ? "managed" : unowned);
      }
    }
    // Preserve bucket order even when several prefixes share a batched lookup.
    return objects.map((object) => ({ object, category: categories.get(object.key)! }));
  }
}

export function createStoragePrefixRegistry(
  db: Database,
  archivePrefix: string,
  extra: readonly StoragePrefix[] = [],
) {
  // Cold archives remain unindexed even when disabled or nested under a managed prefix.
  const normalizedArchive = archivePrefix.replace(/\/+$/, "");
  const registry = new StoragePrefixRegistry(
    normalizedArchive ? normalizedArchive + "/" : undefined,
  );
  const {
    sysFiles: files,
    agentAttachmentDerivatives: derivatives,
    agentMessages: messages,
  } = schema;
  const fileOwners: Lookup = async (keys) => {
    const rows = await db
      .select({ key: files.objectKey })
      .from(files)
      .where(and(inArray(files.objectKey, keys), ne(files.status, FILE_STATUSES.CLEANED)));
    return new Set(rows.map((row) => row.key));
  };
  for (const type of FILE_BIZ_TYPE_VALUES)
    registry.register({ prefix: type + "/", owners: fileOwners });
  registry.register({
    prefix: "agent-derivatives/",
    async owners(keys) {
      const rows = await db
        .select({ key: derivatives.objectKey })
        .from(derivatives)
        .where(and(isNotNull(derivatives.objectKey), inArray(derivatives.objectKey, keys)));
      return new Set(rows.map((row) => row.key!));
    },
  });
  registry.register({
    prefix: "agent/results/",
    async owners(keys) {
      // Transcript blobs map message positions to storage keys.
      const rows = await db.execute<{ key: string }>(sql`
      select distinct blob.value as key from ${messages}
      cross join lateral jsonb_each_text(${messages.blobs}) as blob
      where ${messages.namespace}='transcript' and ${inArray(sql`blob.value`, keys)}
    `);
      return new Set(rows.rows.map((row) => row.key));
    },
  });
  registry.register({
    prefix: "agent/blobs/",
    async owners(keys) {
      // Checkpoints serialize [scope, collection] into a text column shared with plain namespaces.
      const key = sql<string>`'agent/blobs/' || (${messages.value}->>'etag')`;
      const rows = await db
        .selectDistinct({ key })
        .from(messages)
        .where(
          and(
            sql`case when ${messages.namespace} is json array then ${messages.namespace}::jsonb ->> -1 end = 'objects'`,
            inArray(key, keys),
          ),
        );
      return new Set(rows.map((row) => row.key));
    },
  });
  for (const rule of extra) registry.register(rule);
  return registry;
}
