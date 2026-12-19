import { createHmac, randomBytes, randomUUID } from "node:crypto";

import { type Database, schema } from "@workspace/db";
import { and, eq, isNull, asc, inArray, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { parse, serialize } from "hono/utils/cookie";

import type { DatabaseTransaction } from "../authz/service";

const HOUR_MS = 60 * 60 * 1000;
const SESSION_REFRESH_MS = 24 * HOUR_MS;
const SESSION_LIFETIME_MS = 7 * SESSION_REFRESH_MS;
const SESSION_MAX_AGE_HOURS = 720;
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_HOURS * HOUR_MS;
const IMPERSONATION_LIFETIME_MS = HOUR_MS;
export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;

export const sessionUser = {
  id: schema.sysUsers.id,
  username: schema.sysUsers.username,
  name: schema.sysUsers.name,
  email: schema.sysUsers.email,
  deptId: schema.sysUsers.deptId,
};

/** PostgreSQL's wall clock is authoritative, including after a transaction waits for a row lock. */
export function activeSession(
  sessions: {
    expiresAt: PgColumn;
    impersonatedBy: PgColumn;
    createdAt: PgColumn;
  } = schema.sysSessions,
): SQL<boolean> {
  return sql<boolean>`(${sessions.expiresAt} > clock_timestamp() AND (
    ${sessions.impersonatedBy} IS NOT NULL
    OR ${sessions.createdAt} > clock_timestamp() - ${SESSION_MAX_AGE_HOURS}::int * interval '1 hour'
  ))`;
}

/** Background work carries only the Session ID; it must never renew a Session. */
export async function hasActiveUserSession(tx: DatabaseTransaction, userId: string, id: string) {
  const sessions = schema.sysSessions;
  const [session] = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        eq(sessions.id, id),
        isNull(sessions.impersonatedBy),
        activeSession(),
      ),
    )
    .for("share");
  return !!session;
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

export function sessionsRelatedTo(...userIds: string[]) {
  return or(
    inArray(schema.sysSessions.userId, userIds),
    inArray(schema.sysSessions.impersonatedBy, userIds),
  )!;
}

/** Locks parent Sessions before their Impersonation children, as restoration and FK cascades do. */
export async function deleteSessions(tx: DatabaseTransaction, condition: SQL) {
  const sessions = schema.sysSessions;
  await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(condition)
    .orderBy(sql`${sessions.impersonatorSessionId} NULLS FIRST`, asc(sessions.id))
    .for("update");
  const rows = await tx
    .delete(sessions)
    .where(condition)
    .returning({ ...revocableSession, active: activeSession() });
  return rows
    .filter((row) => row.active)
    .map(({ id, userId, impersonatedBy }) => ({ id, userId, impersonatedBy }));
}

type TokenPurpose =
  | "api-key"
  | "agent-message"
  | "sso-state"
  | "session"
  | "password-reset"
  | "mfa-challenge"
  | "mfa-recovery";

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(secret: string, purpose: TokenPurpose, rawToken: string): string {
  return createHmac("sha256", secret).update(`${purpose}:${rawToken}`).digest("hex");
}

function createAuthCookie(appUrl: string, baseName: string) {
  const secure = new URL(appUrl).protocol === "https:";
  const name = secure ? `__Host-${baseName}` : baseName;

  function set(rawToken: string, maxAge: number): string {
    return serialize(name, rawToken, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure,
      maxAge,
    });
  }

  return {
    read(headers: Headers): string | undefined {
      return parse(headers.get("cookie") ?? "", name)[name] || undefined;
    },
    set,
    clear: () => set("", 0),
  };
}

export function createSessionCookie(appUrl: string) {
  return createAuthCookie(appUrl, "sid");
}

export function createSsoCookie(appUrl: string) {
  return createAuthCookie(appUrl, "sso");
}

export function createMfaChallengeCookie(appUrl: string) {
  return createAuthCookie(appUrl, "mfa");
}
