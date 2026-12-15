import { randomUUID } from "node:crypto";

import { type Database, schema } from "@workspace/db";
import { SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { and, eq, ne, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";
import { recordCommittedAuditDiff } from "../../middlewares/audit";
import { insertUserRoleBindings } from "../authz/bindings";
import type { DatabaseTransaction } from "../authz/service";
import {
  expiredPersonalSession,
  hasRecentSso,
  type PersonalSession,
  personalSessionFilter,
  requireRecentSso,
  verifySensitiveCredential,
} from "../sessions/reauthentication";
import type { SessionGovernanceService } from "../sessions/service";
import { createSsoCookie, generateToken, hashToken, sessionUser } from "../sessions/store";
import type { IdentityProvider, SsoFlow, SsoIdentity } from "./providers";

const FLOW_TTL_SECONDS = 300;
const { sysUsers: users, sysUserIdentities: identities, sysSessions: sessions } = schema;

type AccountFlow =
  | { intent: "bind"; actor: PersonalSession; passwordProof: string | null }
  | { intent: "reauthenticate"; actor: PersonalSession; fromSetup: boolean };
type Intent = { intent: "login" } | AccountFlow;
type Pending = Intent & { provider: string; issuer: string; flow: SsoFlow };
type Client = { ip: string | null; userAgent: string | null };

export function createSsoService(options: {
  db: Database;
  redis: Redis;
  authSecret: string;
  appUrl: string;
  providers: readonly IdentityProvider[];
  sessionGovernance: Pick<SessionGovernanceService, "signInWithIdentity" | "readSession">;
}) {
  const { db, redis, authSecret, appUrl, sessionGovernance } = options;
  const providers = new Map(options.providers.map((provider) => [provider.id, provider]));
  const cookie = createSsoCookie(appUrl);
  const resultPath = "/account?tab=credentials";
  const key = (state: string, browser: string) =>
    REDIS_KEY_PREFIXES.ssoState + hashToken(authSecret, "sso-state", state + ":" + browser);

  function getProvider(id: string) {
    const provider = providers.get(id);
    if (!provider) throw DomainError.notFound("errors.ssoProviderUnavailable");
    return provider;
  }

  function matchingIdentity(provider: IdentityProvider, subject?: string) {
    return and(
      eq(identities.provider, provider.id),
      eq(identities.issuer, provider.issuer),
      subject === undefined ? undefined : eq(identities.subject, subject),
    );
  }

  async function lockUser(tx: DatabaseTransaction, userId: string) {
    const [user] = await tx
      .select({
        ...sessionUser,
        banned: users.banned,
        deletedAt: users.deletedAt,
        serviceAccount: users.serviceAccount,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!user || user.banned || user.deletedAt || user.serviceAccount)
      throw expiredPersonalSession();
    return user;
  }

  async function lockAccountSession(tx: DatabaseTransaction, actor: PersonalSession) {
    const user = await lockUser(tx, actor.userId);
    const [session] = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(personalSessionFilter(actor))
      .for("update");
    if (!session) throw expiredPersonalSession();
    return user;
  }

  async function start(provider: IdentityProvider, intent: Intent) {
    const browser = generateToken();
    const flow: SsoFlow = {
      state: generateToken(),
      nonce: generateToken(),
      codeVerifier: generateToken(),
      reauthenticate: intent.intent === "reauthenticate",
      redirectUri: new URL(`/api/auth/sso/${provider.id}/callback`, appUrl).href,
    };
    const authorizationUrl = await provider.authorize(flow).catch(() => {
      throw DomainError.badRequest("errors.ssoProviderUnavailable");
    });
    const pending: Pending = { ...intent, provider: provider.id, issuer: provider.issuer, flow };
    await redis.set(key(flow.state, browser), JSON.stringify(pending), "EX", FLOW_TTL_SECONDS);
    return {
      authorizationUrl: authorizationUrl.href,
      setCookie: cookie.set(browser, FLOW_TTL_SECONDS),
    };
  }

  async function insertBinding(
    tx: DatabaseTransaction,
    provider: IdentityProvider,
    subject: string,
    userId: string,
  ) {
    const [binding] = await tx
      .insert(identities)
      .values({ id: randomUUID(), provider: provider.id, issuer: provider.issuer, subject, userId })
      .onConflictDoNothing()
      .returning({ id: identities.id });
    if (!binding) throw DomainError.conflict("errors.ssoIdentityAlreadyBound");
    return binding;
  }

  async function resolveLoginUser(
    tx: DatabaseTransaction,
    provider: IdentityProvider,
    identity: SsoIdentity,
  ) {
    // The identity and its User are provisioned together. Serialize callbacks for the same subject.
    const lock = JSON.stringify([provider.id, provider.issuer, identity.subject]);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
    const condition = matchingIdentity(provider, identity.subject);
    const [known] = await tx
      .select({ id: identities.id, userId: identities.userId })
      .from(identities)
      .where(condition);
    if (known) {
      const user = await lockUser(tx, known.userId);
      // An unlink may have won while the callback waited for the User lock.
      const [binding] = await tx
        .select({ id: identities.id })
        .from(identities)
        .where(eq(identities.id, known.id));
      if (!binding) throw DomainError.forbidden("errors.ssoIdentityNotBound");
      return user;
    }

    const provisioning = provider.autoProvision;
    if (
      !provisioning ||
      !identity.verifiedEmail ||
      !z.email().safeParse(identity.verifiedEmail).success
    )
      throw DomainError.forbidden("errors.ssoIdentityNotBound");
    const { sysDepartments: departments, sysRoles: roles } = schema;
    const [department] = await tx
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.id, provisioning.deptId), eq(departments.status, "active")))
      .for("share");
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(
          eq(roles.id, provisioning.roleId),
          eq(roles.status, "active"),
          ne(roles.code, SUPER_ADMIN_ROLE_CODE),
        ),
      )
      .for("share");
    if (!department || !role) throw DomainError.forbidden("errors.ssoProvisioningUnavailable");

    // Even a verified email can belong to a local User. Linking requires that User's Session.
    const id = randomUUID();
    const email = identity.verifiedEmail.toLowerCase();
    const [user] = await tx
      .insert(users)
      .values({
        id,
        username: `sso-${id.replaceAll("-", "").slice(0, 24)}`,
        email,
        name: identity.name?.trim().slice(0, 100) || email.slice(0, 100),
        deptId: department.id,
      })
      .onConflictDoNothing()
      .returning(sessionUser);
    if (!user) throw DomainError.conflict("errors.ssoIdentityNotBound");
    await insertUserRoleBindings(tx, [{ userId: user.id, roleId: role.id }]);
    await insertBinding(tx, provider, identity.subject, user.id);
    return user;
  }

  return {
    listProviders() {
      return Array.from(providers.values(), ({ id, name }) => ({ id, name }));
    },

    async account(actor: PersonalSession) {
      const [[user], bindings, recentSso] = await Promise.all([
        db
          .select({ passwordHash: users.passwordHash })
          .from(users)
          .where(eq(users.id, actor.userId)),
        db
          .select({
            id: identities.id,
            provider: identities.provider,
            issuer: identities.issuer,
            createdAt: identities.createdAt,
          })
          .from(identities)
          .where(eq(identities.userId, actor.userId))
          .orderBy(identities.createdAt),
        hasRecentSso(db, actor),
      ]);
      if (!user) throw expiredPersonalSession();
      return {
        hasPassword: user.passwordHash !== null,
        recentSso,
        providers: Array.from(providers.values(), ({ id, name }) => ({ id, name })),
        identities: bindings.map(({ issuer, createdAt, ...item }) => ({
          ...item,
          enabled: providers.get(item.provider)?.issuer === issuer,
          createdAt: createdAt.toISOString(),
        })),
      };
    },

    startLogin: (provider: string) => start(getProvider(provider), { intent: "login" }),

    async startBinding(provider: string, actor: PersonalSession, currentPassword?: string) {
      const passwordHash = await verifySensitiveCredential(db, actor, currentPassword);
      return start(getProvider(provider), {
        intent: "bind",
        actor,
        passwordProof: passwordHash && hashToken(authSecret, "sso-state", passwordHash),
      });
    },

    async startReauthentication(id: string, actor: PersonalSession, fromSetup: boolean) {
      const provider = getProvider(id);
      const [binding] = await db
        .select({ id: identities.id })
        .from(identities)
        .where(and(eq(identities.userId, actor.userId), matchingIdentity(provider)));
      if (!binding) throw DomainError.forbidden("errors.ssoIdentityNotBound");
      return start(provider, { intent: "reauthenticate", actor, fromSetup });
    },

    async callback(id: string, callbackQuery: URLSearchParams, headers: Headers, client: Client) {
      const provider = getProvider(id);
      const browser = cookie.read(headers);
      const state = callbackQuery.get("state");
      if (!browser || !state || callbackQuery.getAll("state").length !== 1)
        throw DomainError.badRequest("errors.ssoFlowInvalid");
      const raw = await redis.getdel(key(state, browser));
      if (!raw) throw DomainError.badRequest("errors.ssoFlowInvalid");
      const pending: Pending = JSON.parse(raw);
      if (pending.provider !== id || pending.issuer !== provider.issuer)
        throw DomainError.badRequest("errors.ssoFlowInvalid");

      const callback = new URL(pending.flow.redirectUri);
      callback.search = callbackQuery.toString();
      const { intent } = pending;
      const identity = await provider.exchange(callback, pending.flow).catch(async () => {
        if (intent === "login") {
          await db.insert(schema.sysLoginLogs).values({
            username: provider.id,
            ...client,
            status: "failure",
            failReason: "SSO_VERIFICATION_FAILED",
          });
        }
        throw DomainError.badRequest("errors.ssoVerificationFailed");
      });

      if (intent === "login") {
        const result = await sessionGovernance.signInWithIdentity(
          (tx) => resolveLoginUser(tx, provider, identity),
          client,
        );
        return {
          location: result.mfaRequired ? "/login?ssoMfa=true" : "/",
          setCookies: [cookie.clear(), ...result.setCookies],
        };
      }

      // Commit a binding or reauthentication only to the Session that started the flow.
      const current = await options.sessionGovernance.readSession(headers);
      if (current.session?.authContext.sessionId !== pending.actor.sessionId)
        throw expiredPersonalSession();
      await db.transaction(async (tx) => {
        const user = await lockAccountSession(tx, pending.actor);
        if (intent === "bind") {
          if (pending.passwordProof === null) {
            await requireRecentSso(tx, pending.actor);
          } else if (
            !user.passwordHash ||
            hashToken(authSecret, "sso-state", user.passwordHash) !== pending.passwordProof
          ) {
            throw DomainError.badRequest("errors.currentPasswordInvalid");
          }
          await insertBinding(tx, provider, identity.subject, user.id);
        } else {
          const [binding] = await tx
            .select({ id: identities.id })
            .from(identities)
            .where(
              and(eq(identities.userId, user.id), matchingIdentity(provider, identity.subject)),
            );
          if (!binding) throw DomainError.forbidden("errors.ssoIdentityNotBound");
          await tx
            .update(sessions)
            .set({
              reauthenticatedIdentityId: binding.id,
              reauthenticatedAt: sql`clock_timestamp()`,
            })
            .where(eq(sessions.id, pending.actor.sessionId));
        }
      });
      await recordCommittedAuditDiff(
        {
          verifiedUserId: pending.actor.userId,
          meta: { provider: id, intent },
        },
        302,
      );
      return {
        location: intent === "reauthenticate" && pending.fromSetup ? "/mfa-setup" : resultPath,
        setCookies: [cookie.clear()],
      };
    },

    async unlink(actor: PersonalSession, id: string, currentPassword?: string) {
      const expected = await verifySensitiveCredential(db, actor, currentPassword);
      await db.transaction(async (tx) => {
        const user = await lockAccountSession(tx, actor);
        if (user.passwordHash !== expected)
          throw DomainError.badRequest("errors.currentPasswordInvalid");
        if (expected === null) {
          await requireRecentSso(tx, actor);
          const remaining = await tx
            .select({ provider: identities.provider, issuer: identities.issuer })
            .from(identities)
            .where(and(eq(identities.userId, user.id), ne(identities.id, id)));
          if (!remaining.some((item) => providers.get(item.provider)?.issuer === item.issuer))
            throw DomainError.conflict("errors.ssoLastLoginMethod");
        }
        const [binding] = await tx
          .delete(identities)
          .where(and(eq(identities.id, id), eq(identities.userId, user.id)))
          .returning({ id: identities.id });
        if (!binding) throw DomainError.notFound("errors.ssoIdentityNotBound");
      });
      await recordCommittedAuditDiff({ meta: { identityId: id, unlinked: true } });
      return { unlinked: true as const };
    },
  };
}
