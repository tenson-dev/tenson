import { type Database, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { eq } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { createUserQueryRepo } from "../users/query";

export function createMeProfileService(db: Database, fieldCryptoKeyRing: FieldCryptoKeyRing) {
  const { findRawUserById, hydrateUsers, phoneField } = createUserQueryRepo(db, fieldCryptoKeyRing);

  function requireUser<T>(user: T | null | undefined): T {
    if (!user) throw DomainError.notFound("errors.userNotFound");
    return user;
  }

  return {
    async get(userId: string) {
      const raw = requireUser(await findRawUserById(userId));
      const [user] = await hydrateUsers([raw]);
      const profile = requireUser(user);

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
      const sealed = input.phone === undefined ? undefined : phoneField.seal(input.phone);
      const diff = await db.transaction(async (tx) => {
        const before = requireUser(await findRawUserById(userId, tx, { lockForUpdate: true }));
        const [after] = await tx
          .update(schema.sysUsers)
          .set({
            name: input.name,
            phoneEncrypted: sealed?.encrypted,
            phoneHash: sealed?.hash,
            updatedAt: new Date(),
          })
          .where(eq(schema.sysUsers.id, userId))
          .returning({
            name: schema.sysUsers.name,
            phoneEncrypted: schema.sysUsers.phoneEncrypted,
          });

        const snapshot = (user: { name: string; phoneEncrypted: string | null }) => ({
          name: user.name,
          phoneMasked: phoneField.maskFromCiphertext(user.phoneEncrypted, { userId }),
        });
        return { before: snapshot(before), after: snapshot(requireUser(after)) };
      });
      recordAuditDiff(diff);
    },
  };
}
