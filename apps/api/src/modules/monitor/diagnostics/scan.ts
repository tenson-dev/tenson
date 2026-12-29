import type { schema } from "@tenson/db";

import type { StoragePrefixRegistry } from "../../storage/governance/prefix-registry";
import type { ObjectStorageClient } from "../../storage/transport/s3";

type Report = typeof schema.sysStorageInspections.$inferSelect;
const MAX_OBJECTS = 50_000;
const MAX_SAMPLE = 1_000;

export async function scanStorage(
  storage: Pick<ObjectStorageClient, "listObjects">,
  registry: StoragePrefixRegistry,
  startedAt: Date,
) {
  const summary: NonNullable<Report["summary"]> = {
    managed: { count: 0, bytes: 0 },
    grace_period: { count: 0, bytes: 0 },
    orphan: { count: 0, bytes: 0 },
    retained: { count: 0, bytes: 0 },
    unmanaged: { count: 0, bytes: 0 },
  };
  const orphanSample: Report["orphanSample"] = [];
  let continuationToken: string | undefined;
  let scanned = 0;
  do {
    const page = await storage.listObjects({
      continuationToken,
      maxKeys: Math.min(1000, MAX_OBJECTS - scanned),
    });
    const items = await registry.classify(page.objects, startedAt);
    for (let index = 0; index < items.length; index++) {
      const { object, category } = items[index]!;
      summary[category].count++;
      summary[category].bytes += object.sizeBytes;
      if (category === "orphan" && orphanSample.length < MAX_SAMPLE) {
        orphanSample.push({ ...object, lastModified: object.lastModified.toISOString() });
      }
      if (++scanned === MAX_OBJECTS) {
        const hasMore = index < items.length - 1 || Boolean(page.nextToken);
        return { summary, orphanSample, truncated: hasMore };
      }
    }
    continuationToken = page.nextToken;
  } while (continuationToken);
  return { summary, orphanSample, truncated: false };
}
