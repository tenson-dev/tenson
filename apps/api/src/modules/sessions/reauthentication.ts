import { type DbSelectable, schema } from "@workspace/db";
import { ERROR_CODES } from "@workspace/shared";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { verifyPassword } from "./password";
import { activeSession } from "./store";

const sessions = schema.sysSessions;
const users = schema.sysUsers;

export type PersonalSession = { userId: string; sessionId: string };

export function personalSessionFilter(actor: PersonalSession) {
  return and(
    eq(sessions.id, actor.sessionId),
    eq(sessions.userId, actor.userId),
    isNull(sessions.impersonatedBy),
    activeSession(),
  );
}

export function expiredPersonalSession() {
  return new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.sessionExpired");
}

export async function hasRecentSso(db: DbSelectable, actor: PersonalSession) {
  const [proof] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        personalSessionFilter(actor),
        isNotNull(sessions.reauthenticatedIdentityId),
        sql`${sessions.reauthenticatedAt} > clock_timestamp() - interval '5 minutes'`,
      ),
    );
  return Boolean(proof);
}

export async function requireRecentSso(db: DbSelectable, actor: PersonalSession) {
  if (!(await hasRecentSso(db, actor)))
    throw DomainError.forbidden("errors.ssoReauthenticationRequired");
}

export async function verifySensitiveCredential(
  db: DbSelectable,
  actor: PersonalSession,
  currentPassword: string | undefined,
) {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(and(eq(users.id, actor.userId), eq(users.banned, false), isNull(users.deletedAt)));
  if (!user) throw expiredPersonalSession();
  if (user.passwordHash === null) {
    await requireRecentSso(db, actor);
  } else if (!currentPassword || !(await verifyPassword(currentPassword, user.passwordHash))) {
    throw DomainError.badRequest("errors.currentPasswordInvalid");
  }
  return user.passwordHash;
}
