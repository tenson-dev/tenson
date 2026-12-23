import { randomUUID } from "node:crypto";

import { deleteApiKeyMemories } from "@tenson/agent/server";
import { type Database, schema } from "@tenson/db";
import { type AuthzSnapshot } from "@tenson/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordCommittedAuditDiff } from "../../middlewares/audit";
import { assertPermissionsWithinActorScope } from "../authz/governance";
import {
  type AuthzService,
  type DatabaseTransaction,
  verifyTargetUserGovernable,
} from "../authz/service";
import { isMfaSetupRequired } from "../sessions/mfa-policy";
import { passwordChangeRequired, passwordLifecycle } from "../sessions/password-policy";
import { generateToken, hashToken } from "../sessions/store";
import type { SettingsReader } from "../settings/reader";

const keys = schema.sysApiKeys;
const users = schema.sysUsers;
const publicFields = {
  id: keys.id,
  name: keys.name,
  prefix: keys.prefix,
  permissions: keys.permissions,
  expiresAt: keys.expiresAt,
  createdAt: keys.createdAt,
  lastUsedAt: keys.lastUsedAt,
  lastUsedIp: keys.lastUsedIp,
  revokedAt: keys.revokedAt,
};

function toPublicKey({
  expiresAt,
  createdAt,
  lastUsedAt,
  revokedAt,
  ...key
}: Pick<typeof keys.$inferSelect, keyof typeof publicFields>) {
  return {
    ...key,
    expiresAt: expiresAt.toISOString(),
    createdAt: createdAt.toISOString(),
    lastUsedAt: lastUsedAt?.toISOString() ?? null,
    revokedAt: revokedAt?.toISOString() ?? null,
  };
}

interface KeyTarget {
  userId: string;
  delegate: boolean;
}

interface CreateKey {
  name: string;
  permissions: string[];
  expiresAt: string;
}

export async function revokeApiKeysForUsers(tx: DatabaseTransaction, userIds: string[]) {
  const revoked = await tx
    .update(keys)
    .set({ revokedAt: sql`clock_timestamp()` })
    .where(and(inArray(keys.userId, userIds), isNull(keys.revokedAt)))
    .returning({ id: keys.id, userId: keys.userId });
  for (const [userId, rows] of Map.groupBy(revoked, (row) => row.userId)) {
    await deleteApiKeyMemories(
      tx,
      userId,
      rows.map((row) => row.id),
    );
  }
}

export async function activeApiKeyPermissions(tx: DatabaseTransaction, userId: string, id: string) {
  const [key] = await tx
    .select({ permissions: keys.permissions })
    .from(keys)
    .where(
      and(
        eq(keys.userId, userId),
        eq(keys.id, id),
        isNull(keys.revokedAt),
        sql`${keys.expiresAt} > clock_timestamp()`,
      ),
    )
    .for("share");
  return key?.permissions;
}

export function createApiKeyService(
  db: Database,
  authSecret: string,
  authz: AuthzService,
  settings: SettingsReader,
) {
  async function authorize(
    source: Parameters<typeof verifyTargetUserGovernable>[0],
    target: KeyTarget,
    actor: AuthzSnapshot,
    lock = false,
  ) {
    if (!target.delegate) return;
    const owner = await verifyTargetUserGovernable(source, target.userId, actor, { lock });
    if (!owner.serviceAccount) throw DomainError.forbidden("errors.serviceAccountRequired");
    return owner;
  }

  return {
    async authenticate(presented: string) {
      const [credential] = await db
        .select({
          id: keys.id,
          userId: keys.userId,
          permissions: keys.permissions,
          serviceAccount: users.serviceAccount,
          ...passwordLifecycle,
          locale: users.locale,
          timezone: users.timezone,
        })
        .from(keys)
        .innerJoin(users, eq(keys.userId, users.id))
        .where(
          and(
            eq(keys.tokenHash, hashToken(authSecret, "api-key", presented)),
            isNull(keys.revokedAt),
            isNull(users.deletedAt),
            eq(users.banned, false),
            sql`${keys.expiresAt} > clock_timestamp()`,
          ),
        );
      if (!credential) return;

      const { id, userId, serviceAccount, passwordHash, locale, timezone } = credential;
      const [snapshot, mfaRequired, passwordRequired] = await Promise.all([
        authz.getSnapshot(userId),
        !serviceAccount && isMfaSetupRequired(db, settings, [userId]),
        passwordHash !== null && passwordChangeRequired(settings, credential),
      ]);
      if (mfaRequired || passwordRequired) return;

      const permissions = new Set(credential.permissions);
      return {
        id,
        preferences: { locale, timezone },
        // The Role still supplies Data Scope, but Bearer credentials never inherit Super Admin bypass.
        authz: {
          ...snapshot,
          isSuperAdmin: false,
          permissions: snapshot.permissions.filter((permission) => permissions.has(permission)),
        },
      };
    },

    async recordUse(id: string, ip: string | null) {
      const [active] = await db
        .update(keys)
        .set({ lastUsedAt: sql`clock_timestamp()`, lastUsedIp: ip })
        .where(
          and(eq(keys.id, id), isNull(keys.revokedAt), sql`${keys.expiresAt} > clock_timestamp()`),
        )
        .returning({ id: keys.id });
      return active;
    },

    async list(target: KeyTarget, actor: AuthzSnapshot) {
      const owner = await authorize(db, target, actor);
      const snapshot = owner?.snapshot ?? actor;
      const items = await db
        .select(publicFields)
        .from(keys)
        .where(eq(keys.userId, target.userId))
        .orderBy(desc(keys.createdAt), keys.id);
      return {
        items: items.map(toPublicKey),
        grantablePermissions: snapshot.permissions.filter((permission) =>
          actor.permissions.includes(permission),
        ),
      };
    },

    async create(target: KeyTarget, actor: AuthzSnapshot, input: CreateKey) {
      const expiresAt = new Date(input.expiresAt);
      if (expiresAt <= new Date()) throw DomainError.badRequest("errors.apiKeyExpiry");
      const token = `tak_${generateToken()}`;
      const permissions = [...new Set(input.permissions)];
      const created = await db.transaction(async (tx) => {
        await authorize(tx, target, actor, true);
        const owner = await authz.getLockedSnapshot(tx, target.userId);
        if (!owner) throw DomainError.forbidden("errors.userDisabled");
        assertPermissionsWithinActorScope(actor, permissions);
        // Use the registry-backed snapshot even when the owner has the Super Admin Role.
        assertPermissionsWithinActorScope({ ...owner, isSuperAdmin: false }, permissions);
        const [row] = await tx
          .insert(keys)
          .values({
            id: randomUUID(),
            userId: target.userId,
            name: input.name,
            permissions: owner.permissions.filter((permission) => permissions.includes(permission)),
            expiresAt,
            prefix: token.slice(0, 12),
            tokenHash: hashToken(authSecret, "api-key", token),
          })
          .returning(publicFields);
        return toPublicKey(row!);
      });
      await recordCommittedAuditDiff(
        { before: null, after: created, meta: { targetUserId: target.userId } },
        201,
      );
      return { ...created, token };
    },

    async revoke(target: KeyTarget, actor: AuthzSnapshot, id: string) {
      const revoked = await db.transaction(async (tx) => {
        await authorize(tx, target, actor, true);
        const [row] = await tx
          .update(keys)
          .set({ revokedAt: sql`clock_timestamp()` })
          .where(and(eq(keys.id, id), eq(keys.userId, target.userId), isNull(keys.revokedAt)))
          .returning(publicFields);
        if (!row) throw DomainError.notFound("errors.apiKeyNotFound");
        await deleteApiKeyMemories(tx, target.userId, [id]);
        return toPublicKey(row);
      });
      await recordCommittedAuditDiff({ after: revoked, meta: { targetUserId: target.userId } });
      return revoked;
    },
  };
}
