import { type Database, schema } from "@tenson/db";
import { and, inArray, isNotNull, sql } from "drizzle-orm";

import type { StoragePrefix } from "../../storage/governance/prefix-registry";

export function agentStoragePrefixes(db: Database): StoragePrefix[] {
  const { agentAttachmentDerivatives: derivatives, agentMessages: messages } = schema;
  return [
    {
      prefix: "agent-derivatives/",
      async owners(keys) {
        const rows = await db
          .select({ key: derivatives.objectKey })
          .from(derivatives)
          .where(and(isNotNull(derivatives.objectKey), inArray(derivatives.objectKey, keys)));
        return new Set(rows.map((row) => row.key!));
      },
    },
    {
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
    },
    {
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
    },
  ];
}
