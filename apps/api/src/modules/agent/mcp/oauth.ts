import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  decryptField,
  encryptField,
  schema,
  type AgentMcpServerRow,
  type Database,
  type FieldCryptoKeyRing,
} from "@tenson/db";
import { type AuthzSnapshot, hasPermissions, PERMISSIONS } from "@tenson/shared";
import { and, eq, asc, arrayContained, arrayContains } from "drizzle-orm";
import * as oauth from "openid-client";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { REDIS_KEY_PREFIXES } from "../../../lib/redis-namespaces";
import type { ApiRuntime } from "../../../lib/runtime";
import { createSafeNetworkFetch, resolveSafeNetworkTarget } from "../../../lib/ssrf";
import { recordAuditDiff } from "../../../middlewares/audit";
import type { CreateMcpServerBody, UpdateMcpServerBody } from "./schema";
import type { McpServerServiceOptions } from "./service";

const servers = schema.agentMcpServers;
const tokens = schema.agentMcpUserTokens;
export const callbackPath = "/api/agents/mcp-oauth/callback";
export const secretAad = (id: number) => ({
  table: "agent_mcp_servers",
  column: "oauth_client_secret_encrypted",
  recordId: String(id),
});
export const tokenAad = (id: number) => ({
  table: "agent_mcp_user_tokens",
  column: "token_payload_encrypted",
  recordId: String(id),
});

const invalid = () => DomainError.badRequest("validation.mcpOAuthConfig");
const failed = () => DomainError.badRequest("errors.mcpOAuthFailed");
const guard = (allowedHosts?: readonly string[]) =>
  ({
    allowedHosts,
    invalidUrlErrorKey: "errors.mcpUrlInvalid",
    blockedUrlErrorKey: "errors.mcpUrlBlocked",
  }) as const;
async function boundedResponse(response: Response, maxBytes: number) {
  if (!response.body) return response;
  // Enforce the limit while reading, even for chunked replies without Content-Length.
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw failed();
    chunks.push(chunk);
  }
  return new Response(Buffer.concat(chunks, bytes), response);
}

async function endpoint(raw: string, allowedHosts?: readonly string[]) {
  const { url } = await resolveSafeNetworkTarget(raw, guard(allowedHosts));
  if (
    url.hash ||
    url.searchParams.has("client_secret") ||
    (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  )
    throw invalid();
  return url;
}
export async function oauthSettings(
  body: CreateMcpServerBody | UpdateMcpServerBody,
  allowedHosts?: readonly string[],
  previous?: AgentMcpServerRow,
) {
  const clear = "clearOAuthClientSecret" in body && body.clearOAuthClientSecret;
  const mode =
    body.authMode ??
    (body.authHeaders ||
    ("clearAuthHeaders" in body && body.clearAuthHeaders) ||
    ("clearAuthSecret" in body && body.clearAuthSecret)
      ? "header"
      : previous?.authMode);
  if (mode !== "oauth2") {
    if (body.oauthConfig || clear) throw invalid();
    return { config: null, secret: null };
  }
  if (!body.oauthConfig) {
    if (!previous?.oauthConfig || clear) throw invalid();
    if (body.url !== previous.url) {
      if (previous.oauthClientSecretEncrypted) throw invalid();
      await endpoint(body.url, allowedHosts);
    }
    return { config: previous.oauthConfig, secret: undefined };
  }
  const { clientSecret, ...config } = body.oauthConfig;
  if (clear && clientSecret) throw invalid();
  // Only retain a client secret for the same resource, authorization endpoints and client.
  if (
    previous?.oauthClientSecretEncrypted &&
    !clientSecret &&
    !clear &&
    (body.url !== previous.url ||
      config.tokenUrl !== previous.oauthConfig?.tokenUrl ||
      config.authorizationUrl !== previous.oauthConfig?.authorizationUrl ||
      config.clientId !== previous.oauthConfig?.clientId)
  )
    throw invalid();
  await Promise.all(
    [
      body.url,
      config.authorizationUrl,
      config.tokenUrl,
      ...(config.issuer ? [config.issuer] : []),
    ].map((url) => endpoint(url, allowedHosts)),
  );
  if (config.authServerMetadataUrl) {
    const url = await endpoint(config.authServerMetadataUrl, allowedHosts);
    const res = await createSafeNetworkFetch(guard(allowedHosts))(url, {
      signal: AbortSignal.timeout(body.timeoutMs),
    })
      .then((response) => boundedResponse(response, 64 * 1024))
      .catch(() => {
        throw invalid();
      });
    const metadata = z
      .object({
        issuer: z.string(),
        authorization_endpoint: z.string(),
        token_endpoint: z.string(),
      })
      .safeParse(await res.json().catch(() => null));
    // 只接受与管理员配置完全匹配的元数据，后续不能通过远程元数据切换凭据接收方。
    if (
      !res.ok ||
      !metadata.success ||
      metadata.data.issuer !== config.issuer ||
      metadata.data.authorization_endpoint !== config.authorizationUrl ||
      metadata.data.token_endpoint !== config.tokenUrl
    )
      throw invalid();
  }
  return { config, secret: clear ? null : clientSecret };
}
export function encryptSecret(
  secret: string | null | undefined,
  id: number,
  keys: FieldCryptoKeyRing,
) {
  return secret ? encryptField(secret, keys, secretAad(id)) : secret;
}
function client(
  row: AgentMcpServerRow,
  options: McpServerServiceOptions,
  signal?: AbortSignal,
  timeoutMs = row.timeoutMs,
) {
  const config = row.oauthConfig!;
  const secret =
    row.oauthClientSecretEncrypted &&
    decryptField(
      row.oauthClientSecretEncrypted,
      { ...options.fieldCryptoKeyRing, allowLegacyFormats: false },
      secretAad(row.id),
    );
  const client = new oauth.Configuration(
    {
      issuer: config.issuer ?? new URL(config.authorizationUrl).origin,
      authorization_endpoint: config.authorizationUrl,
      token_endpoint: config.tokenUrl,
    },
    config.clientId,
    undefined,
    secret ? oauth.ClientSecretPost(secret) : oauth.None(),
  );
  // 仅允许经 SSRF 校验且显式放行的本地回环测试服务使用 HTTP。
  if (new URL(config.tokenUrl).protocol === "http:") {
    // oxlint-disable-next-line typescript/no-deprecated -- openid-client marks its explicit local HTTP opt-in deprecated to flag non-TLS use.
    oauth.allowInsecureRequests(client);
  }
  const safeFetch = createSafeNetworkFetch(guard(options.allowedHosts));
  client[oauth.customFetch] = (url, init) =>
    safeFetch(url, {
      ...init,
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
    }).then((response) => boundedResponse(response, 256 * 1024));
  return client;
}
type Payload = { accessToken: string; refreshToken?: string; tokenType: string; scope?: string };
function encryptedToken(
  id: number,
  result: oauth.TokenEndpointResponse,
  keys: FieldCryptoKeyRing,
  previous?: Payload,
) {
  if (result.token_type.toLowerCase() !== "bearer") throw failed();
  const payload: Payload = {
    accessToken: result.access_token,
    refreshToken: result.refresh_token ?? previous?.refreshToken,
    tokenType: result.token_type,
    scope: result.scope ?? previous?.scope,
  };
  return {
    tokenPayloadEncrypted: encryptField(JSON.stringify(payload), keys, tokenAad(id)),
    expiresAt:
      result.expires_in === undefined ? null : new Date(Date.now() + result.expires_in * 1000),
    scope: payload.scope ?? null,
    updatedAt: new Date(),
  };
}
const owned = (userId: string, serverId: number) =>
  and(eq(tokens.userId, userId), eq(tokens.serverId, serverId));
export function scopeWhere(actor: AuthzSnapshot) {
  return actor.isSuperAdmin
    ? undefined
    : arrayContained(servers.requiredPermissions, actor.permissions);
}
export async function accessToken(
  row: AgentMcpServerRow,
  userId: string,
  options: McpServerServiceOptions,
  signal?: AbortSignal,
) {
  // 刷新令牌可能是一次性的。行锁串行化同一 User 在多次并发调用中的刷新与撤销。
  return options.db.transaction(async (tx) => {
    const [saved] = await tx
      .select({ token: tokens, url: servers.url, config: servers.oauthConfig })
      .from(tokens)
      .innerJoin(servers, eq(tokens.serverId, servers.id))
      .where(owned(userId, row.id))
      .for("update", { of: tokens });
    if (!saved || saved.url !== row.url || !isDeepStrictEqual(saved.config, row.oauthConfig))
      return;
    const { token } = saved;
    const payload = JSON.parse(
      decryptField(
        token.tokenPayloadEncrypted,
        { ...options.fieldCryptoKeyRing, allowLegacyFormats: false },
        tokenAad(token.id),
      ),
    ) as Payload;
    const ttl = token.expiresAt ? token.expiresAt.getTime() - Date.now() : Infinity;
    function grant(value: string, ciphertext: string) {
      return {
        value,
        async expire() {
          // 仅使本次实际使用的授权过期，迟到的 401 不能撤销另一请求已刷新的令牌。
          await options.db
            .update(tokens)
            .set({
              expiresAt: new Date(),
              tokenPayloadEncrypted: encryptField(
                JSON.stringify({ accessToken: value, tokenType: "Bearer" }),
                options.fieldCryptoKeyRing,
                tokenAad(token.id),
              ),
              updatedAt: new Date(),
            })
            .where(and(eq(tokens.id, token.id), eq(tokens.tokenPayloadEncrypted, ciphertext)));
        },
      };
    }
    if (ttl > 60000 || (!payload.refreshToken && ttl > 0))
      return grant(payload.accessToken, token.tokenPayloadEncrypted);
    if (!payload.refreshToken) return;
    const next = await oauth
      .refreshTokenGrant(
        client(row, options, signal, Math.min(row.timeoutMs, 10_000)),
        payload.refreshToken,
        { resource: row.url },
      )
      .catch(() => undefined);
    if (!next) {
      if (ttl > 0)
        await tx.update(tokens).set({ expiresAt: new Date() }).where(eq(tokens.id, token.id));
      return;
    }
    const updated = encryptedToken(token.id, next, options.fieldCryptoKeyRing, payload);
    await tx.update(tokens).set(updated).where(eq(tokens.id, token.id));
    return grant(next.access_token, updated.tokenPayloadEncrypted);
  });
}
function stateKey(state: string, sessionId: string, userId: string) {
  return (
    REDIS_KEY_PREFIXES.mcpOAuthState +
    createHash("sha256")
      .update(JSON.stringify([state, sessionId, userId]))
      .digest("hex")
  );
}
function oauthFingerprint(row: AgentMcpServerRow) {
  return createHash("sha256")
    .update(JSON.stringify([row.url, row.oauthConfig, row.oauthClientSecretEncrypted]))
    .digest("hex");
}
export function createPersonalOAuth(runtime: ApiRuntime, allowedHosts?: readonly string[]) {
  const { db, redis, fieldCryptoKeyRing } = runtime;
  const options = { db, fieldCryptoKeyRing, allowedHosts };
  const redirectUri = new URL(callbackPath, runtime.appUrl).href;
  const eligible = (actor: AuthzSnapshot) =>
    and(
      eq(servers.authMode, "oauth2"),
      scopeWhere(actor),
      hasPermissions(actor.permissions, actor.isSuperAdmin, [PERMISSIONS.AGENT_MCP_TEST], "ALL")
        ? undefined
        : eq(servers.status, "active"),
    );
  async function lookup(actor: AuthzSnapshot, slug: string) {
    const [row] = await db
      .select()
      .from(servers)
      .where(and(eligible(actor), eq(servers.slug, slug)));
    if (!row?.oauthConfig) throw DomainError.notFound("errors.mcpServerNotFound");
    return row;
  }
  return {
    async authorize(actor: AuthzSnapshot, sessionId: string, slug: string) {
      const row = await lookup(actor, slug);
      const config = row.oauthConfig!;
      const url = await endpoint(config.authorizationUrl, allowedHosts);
      const state = oauth.randomState();
      const verifier = oauth.randomPKCECodeVerifier();
      const params = {
        response_type: "code",
        client_id: config.clientId,
        redirect_uri: redirectUri,
        resource: row.url,
        scope: config.scopes.join(" "),
        state,
        code_challenge_method: "S256",
        code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
      };
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      await redis.set(
        stateKey(state, sessionId, actor.userId),
        JSON.stringify({ verifier, slug, id: row.id, version: oauthFingerprint(row) }),
        "EX",
        300,
      );
      return { authorizationUrl: url.href };
    },
    async finish(
      actor: AuthzSnapshot,
      sessionId: string,
      query: URLSearchParams,
      signal: AbortSignal,
    ) {
      const state = query.get("state");
      if (!state) throw failed();
      const raw = await redis.getdel(stateKey(state, sessionId, actor.userId));
      if (!raw) throw failed();
      const pending = JSON.parse(raw) as {
        verifier: string;
        slug: string;
        id: number;
        version: string;
      };
      const row = await lookup(actor, pending.slug);
      if (row.id !== pending.id || oauthFingerprint(row) !== pending.version) throw failed();
      const callback = new URL(redirectUri);
      callback.search = query.toString();
      const result = await oauth
        .authorizationCodeGrant(
          client(row, options, signal),
          callback,
          { pkceCodeVerifier: pending.verifier, expectedState: state },
          { resource: row.url },
        )
        .catch(() => {
          throw failed();
        });
      await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(servers)
          .where(eq(servers.id, row.id))
          .for("update");
        if (!locked || oauthFingerprint(locked) !== pending.version) throw failed();
        // 先在事务内取得稳定的记录 ID，再使用该 ID 绑定密文；占位值不会提交。
        const [token] = await tx
          .insert(tokens)
          .values({ serverId: row.id, userId: actor.userId, tokenPayloadEncrypted: "" })
          .onConflictDoUpdate({
            target: [tokens.userId, tokens.serverId],
            set: { updatedAt: new Date() },
          })
          .returning({ id: tokens.id });
        await tx
          .update(tokens)
          .set(encryptedToken(token!.id, result, fieldCryptoKeyRing))
          .where(eq(tokens.id, token!.id));
      });
      recordAuditDiff({ meta: { slug: row.slug, authorized: true } });
    },
    async list(actor: AuthzSnapshot) {
      const rows = await db
        .select({
          name: servers.name,
          slug: servers.slug,
          tokenId: tokens.id,
          expiresAt: tokens.expiresAt,
        })
        .from(servers)
        .leftJoin(tokens, and(eq(tokens.serverId, servers.id), eq(tokens.userId, actor.userId)))
        .where(eligible(actor))
        .orderBy(asc(servers.slug));
      return rows.map(({ name, slug, tokenId, expiresAt }) => ({
        name,
        slug,
        status: !tokenId
          ? ("unauthorized" as const)
          : expiresAt && expiresAt.getTime() <= Date.now()
            ? ("expired" as const)
            : ("authorized" as const),
        expiresAt: expiresAt?.toISOString() ?? null,
      }));
    },
    async revoke(actor: AuthzSnapshot, slug: string) {
      const [deleted] = await db
        .delete(tokens)
        .where(
          and(
            eq(tokens.userId, actor.userId),
            eq(
              tokens.serverId,
              db.select({ id: servers.id }).from(servers).where(eq(servers.slug, slug)),
            ),
          ),
        )
        .returning({ id: tokens.id });
      if (!deleted) throw DomainError.notFound("errors.mcpServerNotFound");
      recordAuditDiff({ meta: { slug, authorized: false } });
      return { deleted: true as const };
    },
  };
}

export async function listPendingOAuthSources(
  db: Database,
  actor: AuthzSnapshot,
  agentSlug: string,
): Promise<Array<{ slug: string; name: string }>> {
  const oauthRows = await db
    .select({
      slug: servers.slug,
      name: servers.name,
      tokenId: tokens.id,
      expiresAt: tokens.expiresAt,
    })
    .from(servers)
    .leftJoin(tokens, and(eq(tokens.serverId, servers.id), eq(tokens.userId, actor.userId)))
    .where(
      and(
        eq(servers.status, "active"),
        eq(servers.authMode, "oauth2"),
        arrayContains(servers.agentIds, [agentSlug]),
        scopeWhere(actor),
      ),
    );
  const now = Date.now();
  return oauthRows
    .filter((row) => !row.tokenId || (row.expiresAt !== null && row.expiresAt.getTime() <= now))
    .map(({ slug, name }) => ({ slug, name }));
}
