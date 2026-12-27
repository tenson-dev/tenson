import { schema } from "@tenson/db";
import { SESSION_REVOKE_REASONS } from "@tenson/shared";
import { inArray } from "drizzle-orm";

import { recordCommittedAuditDiff } from "../../../middlewares/audit";
import type { DatabaseTransaction } from "../../authz/service";
import { deleteSessions, sessionsRelatedTo } from "../store";
import { resolveWebAuthnRp } from "./crypto";
import { createMfaFactors } from "./factors";
import { createLoginMfa } from "./login";
import type { MfaServiceOptions } from "./options";

const totpTable = schema.sysMfaTotp;
const passkeysTable = schema.sysMfaWebauthnCredentials;
const recoveryCodesTable = schema.sysMfaRecoveryCodes;
const challengesTable = schema.sysMfaChallenges;

export function createMfaService(options: MfaServiceOptions) {
  const { db, appUrl, trustedOrigins, publishMfaReset } = options;
  const rp = resolveWebAuthnRp(appUrl, trustedOrigins);

  async function deleteAllMfaRows(tx: DatabaseTransaction, userIds: readonly string[]) {
    if (userIds.length === 0) return;
    const ids = [...userIds];
    await Promise.all([
      tx.delete(totpTable).where(inArray(totpTable.userId, ids)),
      tx.delete(passkeysTable).where(inArray(passkeysTable.userId, ids)),
      tx.delete(recoveryCodesTable).where(inArray(recoveryCodesTable.userId, ids)),
      tx.delete(challengesTable).where(inArray(challengesTable.userId, ids)),
    ]);
  }

  return {
    deleteMfaDataForUsers: deleteAllMfaRows,
    ...createMfaFactors(options, rp),
    ...createLoginMfa(options, rp),

    async resetUserMfa(
      userId: string,
      authorize: (tx: DatabaseTransaction) => Promise<{ id: string; username: string }>,
    ) {
      const { target, revoked } = await db.transaction(async (tx) => {
        const target = await authorize(tx);
        await deleteAllMfaRows(tx, [target.id]);
        const revoked = await deleteSessions(tx, sessionsRelatedTo(target.id));
        return { target, revoked };
      });
      await recordCommittedAuditDiff({
        before: target,
        after: { ...target, mfaReset: true },
      });
      await publishMfaReset(revoked);
    },
  };
}

export { SESSION_REVOKE_REASONS };
