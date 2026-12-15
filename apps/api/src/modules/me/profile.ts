import { type Database, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { loadAssignedRoles } from "../authz/bindings";
import { loadUserRecord } from "../authz/service";
import { createUserQueryRepo } from "../users/query";

export function createMeProfileService(db: Database, fieldCryptoKeyRing: FieldCryptoKeyRing) {
  const { toUserDto, phoneField } = createUserQueryRepo(db, fieldCryptoKeyRing);

  return {
    async get(userId: string) {
      const raw = await loadUserRecord(db, userId);
      const profile = toUserDto(raw, await loadAssignedRoles(db, [userId]));

      return {
        username: profile.username,
        name: profile.name,
        email: profile.email,
        deptId: profile.deptId,
        departmentName: profile.deptName,
        roleNames: profile.roleNames,
        phoneMasked: profile.phoneMasked,
        hasPhone: raw.phoneEncrypted !== null,
        locale: raw.locale,
        timezone: raw.timezone,
        createdAt: profile.createdAt,
      };
    },

    async update(userId: string, input: { name?: string; phone?: string | null }) {
      const sealed = input.phone === undefined ? undefined : phoneField.seal(userId, input.phone);
      const diff = await db.transaction(async (tx) => {
        const before = await loadUserRecord(tx, userId, { lock: true });
        const [after] = await tx
          .update(schema.sysUsers)
          .set({
            name: input.name,
            phoneEncrypted: sealed?.encrypted,
            phoneHash: sealed?.hash,
            updatedAt: new Date(),
          })
          .where(and(eq(schema.sysUsers.id, userId), isNull(schema.sysUsers.deletedAt)))
          .returning({
            name: schema.sysUsers.name,
            phoneEncrypted: schema.sysUsers.phoneEncrypted,
          });

        const snapshot = (user: { name: string; phoneEncrypted: string | null }) => ({
          name: user.name,
          phoneMasked: phoneField.maskFromCiphertext(userId, user.phoneEncrypted),
        });
        if (!after) throw DomainError.notFound("errors.userNotFound");
        return { before: snapshot(before), after: snapshot(after) };
      });
      recordAuditDiff(diff);
    },
  };
}
