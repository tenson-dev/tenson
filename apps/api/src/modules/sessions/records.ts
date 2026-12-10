import { randomUUID } from "node:crypto";

import { type Database, schema } from "@workspace/db";
import { and, eq, gt, isNotNull, or, sql } from "drizzle-orm";

import { generateToken, hashToken } from "./token";

const HOUR_MS = 60 * 60 * 1000;
const SESSION_REFRESH_MS = 24 * HOUR_MS;
const SESSION_LIFETIME_MS = 7 * SESSION_REFRESH_MS;
export const SESSION_MAX_AGE_MS = 30 * SESSION_REFRESH_MS;
const IMPERSONATION_LIFETIME_MS = HOUR_MS;

export const sessionUser = {
  id: schema.sysUsers.id,
  username: schema.sysUsers.username,
  name: schema.sysUsers.name,
  email: schema.sysUsers.email,
  deptId: schema.sysUsers.deptId,
};

export function activeSession() {
  const sessions = schema.sysSessions;
  return and(
    gt(sessions.expiresAt, sql`clock_timestamp()`),
    or(
      isNotNull(sessions.impersonatedBy),
      gt(sessions.createdAt, sql`clock_timestamp() - interval '720 hours'`),
    ),
  );
}

export function regularSessionExpiry(now: Date, createdAt: Date): Date {
  return new Date(
    Math.min(now.getTime() + SESSION_LIFETIME_MS, createdAt.getTime() + SESSION_MAX_AGE_MS),
  );
}

export function regularSessionRenewalCutoff(now: Date): Date {
  // Credential rotation also changes updatedAt. Only the expiry tracks the sliding window.
  return new Date(now.getTime() + SESSION_LIFETIME_MS - SESSION_REFRESH_MS);
}

export function cookieMaxAge(expiresAt: Date): number {
  return Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
}

interface NewSession {
  userId: string;
  ipAddress: string | null;
  userAgent: string | null;
  impersonator?: { userId: string; sessionId: string };
}

export async function insertSession(
  db: Pick<Database, "insert">,
  authSecret: string,
  input: NewSession,
) {
  const now = new Date();
  const expiresAt = input.impersonator
    ? new Date(now.getTime() + IMPERSONATION_LIFETIME_MS)
    : regularSessionExpiry(now, now);
  const token = generateToken();
  const id = randomUUID();
  const impersonatedBy = input.impersonator?.userId ?? null;
  await db.insert(schema.sysSessions).values({
    id,
    userId: input.userId,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    tokenHash: hashToken(authSecret, "session", token),
    createdAt: now,
    updatedAt: now,
    expiresAt,
    impersonatedBy,
    impersonatorSessionId: input.impersonator?.sessionId ?? null,
  });
  return { id, impersonatedBy, expiresAt, token };
}

export const revocableSession = {
  id: schema.sysSessions.id,
  userId: schema.sysSessions.userId,
  impersonatedBy: schema.sysSessions.impersonatedBy,
};

export type RevocableSession = Pick<
  typeof schema.sysSessions.$inferSelect,
  keyof typeof revocableSession
>;

export function sessionsRelatedTo(userId: string) {
  return or(eq(schema.sysSessions.userId, userId), eq(schema.sysSessions.impersonatedBy, userId));
}

export function deleteUserSessions(db: Pick<Database, "delete">, userId: string) {
  return db.delete(schema.sysSessions).where(sessionsRelatedTo(userId)).returning(revocableSession);
}
