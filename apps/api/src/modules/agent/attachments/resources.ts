import { schema } from "@tenson/db";
import { FILE_BIZ_TYPES } from "@tenson/shared";
import { inArray, sql } from "drizzle-orm";

import type { FileResourceContributor } from "../../storage/extensions";
import { hasDerivatives, purgeDerivatives } from "./derivative-cleanup";

const derivatives = schema.agentAttachmentDerivatives;

export const attachmentResources: FileResourceContributor = {
  occupiedBytes: sql`(select coalesce(sum(${derivatives.sizeBytes}), 0) from ${derivatives})`,
  blocksCleanup: hasDerivatives,
  purge: purgeDerivatives,
  async onRetire(tx, retired) {
    // A reused original can have a probe even when it never had a private draft.
    const probes = schema.agentAttachmentProbes;
    await tx.delete(probes).where(
      inArray(
        probes.fileId,
        retired.map(({ id }) => id),
      ),
    );
    const draftIds = retired
      .filter((file) => file.bizType === FILE_BIZ_TYPES.AGENT_ATTACHMENT)
      .map(({ id }) => id);
    if (draftIds.length) {
      const drafts = schema.agentAttachmentDrafts;
      await tx.delete(drafts).where(inArray(drafts.fileId, draftIds));
    }
  },
};
