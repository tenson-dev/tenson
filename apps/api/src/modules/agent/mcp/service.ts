import { isDeepStrictEqual } from "node:util";

import {
  containsMcpSecret,
  discoverMcpCapabilities,
  renderMcpPrompt,
  loadMcpToolEntries,
  type LoadedMcpTools,
  type McpServerRuntimeConfig,
} from "@tenson/agent/mcp";
import type { AgentAuditEvent, AgentAuthContext } from "@tenson/agent/server";
import {
  decryptField,
  encryptField,
  isCurrentFieldCiphertext,
  schema,
  type AgentMcpServerRow,
  type Database,
  type FieldCryptoKeyRing,
  type McpToolPolicyEntry,
} from "@tenson/db";
import {
  type AuthzSnapshot,
  hasPermissions,
  hasDuplicateMcpHeaders,
  REDACTED_VALUE,
  redactSensitiveText,
  sanitizeSentryUrl,
} from "@tenson/shared";
import { DEFAULT_LOCALE, type Locale } from "@tenson/shared/i18n";
import { and, inArray, asc, eq, gt, isNotNull, or, sql } from "drizzle-orm";

import { truncateText } from "../../../lib/async-utils";
import { DomainError, extractPgErrorCode, localizeError } from "../../../lib/errors";
import { logger } from "../../../lib/infra/observability";
import {
  createSafeNetworkFetch,
  isHostAllowlisted,
  resolveSafeNetworkTarget,
} from "../../../lib/infra/ssrf";
import { recordAuditDiff } from "../../../middlewares/audit";
import { assertPermissionsWithinActorScope } from "../../authz/governance";
import { checkBoundRoles, loadBindings, mcpBinding, resolveAgent } from "../definitions/access";
import {
  accessToken,
  scopeWhere,
  oauthSettings,
  encryptSecret,
  secretAad,
  tokenAad,
} from "./oauth";
import type {
  CreateMcpServerBody,
  ResolvePromptBody,
  McpServerItemDto,
  TestMcpServerResponseDto,
  UpdateMcpServerBody,
} from "./schema";
const table = schema.agentMcpServers;

function mcpHeadersAad(recordId: number) {
  return {
    table: "agent_mcp_servers",
    column: "auth_headers_encrypted",
    recordId: String(recordId),
  } as const;
}

function resolveHeaders(
  body: CreateMcpServerBody | UpdateMcpServerBody,
  existing?: AgentMcpServerRow,
) {
  const { authMode, authHeaderName, authHeaderValue, authHeaders } = body;
  const clear =
    ("clearAuthSecret" in body && body.clearAuthSecret) ||
    ("clearAuthHeaders" in body && body.clearAuthHeaders);
  if (
    (authHeaders && (authMode || (clear && Object.keys(authHeaders).length))) ||
    ((authHeaderValue || authHeaderName) && authMode !== "header") ||
    (clear && (authMode === "header" || authMode === "oauth2"))
  ) {
    throw DomainError.badRequest("validation.mcpAuthHeadersConflict");
  }
  let entries = authHeaders;
  if (clear || authMode === "none" || authMode === "oauth2") entries = {};
  if (authMode === "header") {
    if (!authHeaderName) throw DomainError.badRequest("validation.mcpAuthHeaderNameRequired");
    if (authHeaderValue) entries = { [authHeaderName]: authHeaderValue };
    else if (!existing || existing.authHeaderName !== authHeaderName) {
      throw DomainError.badRequest("validation.mcpAuthHeaderValueRequired");
    }
  }

  // 保留凭据时不改写原密文，旧记录中的多个认证头也一并保留。
  const names = entries ? Object.keys(entries).sort() : (existing?.authHeaderNames ?? []);
  const customHeaders = body.customHeaders ?? existing?.customHeaders ?? {};
  if (hasDuplicateMcpHeaders([...names, ...Object.keys(customHeaders)])) {
    throw DomainError.badRequest("validation.mcpHeaderDuplicate");
  }
  return {
    entries,
    metadata: {
      authMode: names.length ? "header" : "none",
      authHeaderName: names[0] ?? null,
      authHeaderNames: names,
      customHeaders,
    } as const,
  };
}

function encryptAuthHeaders(
  headers: Record<string, string>,
  keyRing: FieldCryptoKeyRing,
  recordId: number,
): string {
  return encryptField(JSON.stringify(headers), keyRing, mcpHeadersAad(recordId));
}

function decryptAuthHeaders(
  ciphertext: string | null,
  keyRing: FieldCryptoKeyRing,
  recordId: number,
): Record<string, string> | undefined {
  if (!ciphertext) return undefined;
  const parsed = JSON.parse(decryptField(ciphertext, keyRing, mcpHeadersAad(recordId))) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decrypted MCP auth headers payload is invalid.");
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "string") result[k] = v;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function toDto(
  row: AgentMcpServerRow,
  boundAgents: McpServerItemDto["boundAgents"],
): McpServerItemDto {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    transport: row.transport,
    url: row.url,
    authMode: row.authMode,
    oauthConfig: row.oauthConfig,
    hasOAuthClientSecret: !!row.oauthClientSecretEncrypted,
    authHeaderName: row.authHeaderName,
    customHeaders: row.customHeaders,
    authHeaderNames: [...row.authHeaderNames],
    requiredPermissions: [...row.requiredPermissions],
    boundAgents,
    resourcePolicy: row.resourcePolicy,
    promptPolicy: row.promptPolicy,
    toolPolicy: row.toolPolicy.map((item) => ({
      name: item.name,
      enabled: item.enabled,
      riskLevel: item.riskLevel,
      ...(item.description !== undefined ? { description: item.description } : {}),
      ...(item.inputSchema !== undefined ? { inputSchema: item.inputSchema } : {}),
      ...(item.discoveredAt !== undefined ? { discoveredAt: item.discoveredAt } : {}),
    })),
    timeoutMs: row.timeoutMs,
    status: row.status,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    lastTestError: row.lastTestError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function dedupeToolPolicy(entries: readonly McpToolPolicyEntry[]): McpToolPolicyEntry[] {
  const byName = new Map<string, McpToolPolicyEntry>();
  for (const entry of entries) {
    byName.set(entry.name, {
      name: entry.name,
      enabled: entry.enabled,
      riskLevel: entry.riskLevel,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      ...(entry.inputSchema !== undefined ? { inputSchema: entry.inputSchema } : {}),
      ...(entry.discoveredAt !== undefined ? { discoveredAt: entry.discoveredAt } : {}),
    });
  }
  return [...byName.values()];
}

function approval(entry?: { enabled: boolean }) {
  return { enabled: entry?.enabled ?? false, previouslyConfigured: entry !== undefined };
}
function toAuditSnapshot(row: AgentMcpServerRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    transport: row.transport,
    url: sanitizeSentryUrl(row.url),
    authMode: row.authMode,
    authHeaderName: row.authHeaderName,
    customHeaders: row.customHeaders,
    authHeaderNames: [...row.authHeaderNames],
    requiredPermissions: [...row.requiredPermissions],
    resourcePolicy: row.resourcePolicy.map(({ uri, enabled }) => ({ uri, enabled })),
    promptPolicy: row.promptPolicy.map(({ name, enabled }) => ({ name, enabled })),
    toolPolicy: row.toolPolicy.map((entry) => ({
      name: entry.name,
      enabled: entry.enabled,
      riskLevel: entry.riskLevel,
    })),
    timeoutMs: row.timeoutMs,
    status: row.status,
  };
}

function unwrapDomainError(error: unknown): DomainError | null {
  if (error instanceof DomainError) return error;
  if (error instanceof Error && error.cause) return unwrapDomainError(error.cause);
  return null;
}

function headerSecrets(headers: Record<string, string> | undefined) {
  const secrets: string[] = [];
  for (const value of Object.values(headers ?? {})) {
    const full = value.trim();
    if (!full) continue;
    secrets.push(full);
    // Some servers echo only the credential after the authentication scheme.
    const token = /^[a-z][\w.-]*\s+(.+)$/i.exec(full)?.[1];
    if (token && token.length >= 6) secrets.push(token);
  }
  return secrets;
}

function scrubHeaderValues(text: string, secrets: readonly string[]): string {
  for (const secret of secrets) text = text.replaceAll(secret, REDACTED_VALUE);
  return text;
}

function formatConnectionError(
  error: unknown,
  locale: Locale = DEFAULT_LOCALE,
  secrets: readonly string[] = [],
): string {
  const domainError = unwrapDomainError(error);
  const rawDetail = domainError
    ? localizeError(locale, domainError.messageKey, domainError.messageParams)
    : error instanceof Error && error.message.trim()
      ? error.message.trim()
      : "Connection failed";
  const redacted = redactSensitiveText(scrubHeaderValues(rawDetail, secrets));
  const safeDetail = truncateText(redacted, 400, (len) => `… (${len})`).text;
  return localizeError(locale, "errors.mcpConnectionFailed", { reason: safeDetail });
}

export interface McpServerServiceOptions {
  readonly db: Database;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly allowedHosts?: readonly string[];
  readonly audit?: (event: AgentAuditEvent) => Promise<void>;
}

export function createMcpServerService(options: McpServerServiceOptions) {
  const { db, fieldCryptoKeyRing, allowedHosts, audit } = options;

  async function validateMcpUrl(rawUrl: string, requireHttps: boolean) {
    const target = await resolveSafeNetworkTarget(rawUrl, {
      allowedHosts,
      invalidUrlErrorKey: "errors.mcpUrlInvalid",
      blockedUrlErrorKey: "errors.mcpUrlBlocked",
    });
    if (
      requireHttps &&
      target.url.protocol === "http:" &&
      !isHostAllowlisted(target.url, allowedHosts)
    )
      throw DomainError.badRequest("errors.mcpUrlBlocked");
    return target;
  }

  async function findAccessibleBySlug(actor: AuthzSnapshot, slug: string) {
    const scope = scopeWhere(actor);
    const whereClause = scope ? and(eq(table.slug, slug), scope) : eq(table.slug, slug);
    const [row] = await db.select().from(table).where(whereClause).limit(1);
    return row ?? null;
  }

  function checkedServer(actor: AuthzSnapshot, existing: AgentMcpServerRow) {
    return and(eq(table.id, existing.id), scopeWhere(actor));
  }

  async function connection(row: AgentMcpServerRow, userId: string, signal?: AbortSignal) {
    const grant =
      row.authMode === "oauth2" ? await accessToken(row, userId, options, signal) : undefined;
    if (row.authMode === "oauth2" && !grant) return;
    const target = await validateMcpUrl(row.url, !!row.authHeadersEncrypted || !!grant);
    const safeFetch = createSafeNetworkFetch({
      initialTarget: target,
      allowedHosts,
      invalidUrlErrorKey: "errors.mcpUrlInvalid",
      blockedUrlErrorKey: "errors.mcpUrlBlocked",
    });
    const credentials = grant
      ? undefined
      : decryptAuthHeaders(row.authHeadersEncrypted, fieldCryptoKeyRing, row.id);
    let rejected = false;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      // SSE 可另行指定消息地址，但不能把凭据转发给其他来源。
      if (
        (grant || credentials) &&
        new URL(input instanceof Request ? input.url : input).origin !== target.url.origin
      )
        throw DomainError.badRequest("errors.mcpUrlBlocked");
      const response = await safeFetch(input, init);
      if (grant && response.status === 401) {
        rejected = true;
        await grant.expire();
      }
      return response;
    };
    return {
      secrets: grant ? [grant.value] : headerSecrets(credentials),
      rejected: () => rejected,
      remote: {
        slug: row.slug,
        transport: row.transport,
        url: row.url,
        timeoutMs: row.timeoutMs,
        headers: { ...row.customHeaders, ...credentials },
        fetch,
        bearer: grant ? { userId, accessToken: grant.value } : undefined,
      },
    };
  }
  async function promptServers(actor: AuthzSnapshot, agentId: string, slug?: string) {
    const definition = await resolveAgent(db, actor, agentId);
    const rows = await db
      .select()
      .from(table)
      .where(
        and(
          eq(table.status, "active"),
          inArray(table.id, definition.mcpServerIds),
          scopeWhere(actor),
          slug ? eq(table.slug, slug) : undefined,
        ),
      );
    return rows;
  }
  return {
    async prompts(actor: AuthzSnapshot, agentId: string, signal: AbortSignal) {
      const rows = await promptServers(actor, agentId);
      const authNeeded: Array<{ slug: string; name: string }> = [];
      const tokens = schema.agentMcpUserTokens;
      const authorizations = await db
        .select({ id: tokens.serverId, expiresAt: tokens.expiresAt })
        .from(tokens)
        .where(eq(tokens.userId, actor.userId));
      const expiryByServer = new Map(authorizations.map((a) => [a.id, a.expiresAt]));
      const available = await Promise.all(
        rows.map(async (row) => {
          const expiry = expiryByServer.get(row.id);
          if (
            row.authMode === "oauth2" &&
            (expiry === undefined ||
              (expiry &&
                expiry.getTime() <= Date.now() &&
                !(await accessToken(row, actor.userId, options, signal))))
          ) {
            authNeeded.push({ slug: row.slug, name: row.name });
            return [];
          }
          return [row];
        }),
      );
      return {
        prompts: available.flat().flatMap((row) =>
          row.promptPolicy
            .filter((p) => p.enabled)
            .map(({ name, description, arguments: args }) => ({
              slug: row.slug,
              name,
              description,
              arguments: args,
            })),
        ),
        authNeeded,
      };
    },
    async resolvePrompt(
      actor: AuthzSnapshot,
      agentId: string,
      body: ResolvePromptBody,
      signal: AbortSignal,
    ) {
      const [row] = await promptServers(actor, agentId, body.slug);
      const policy = row?.promptPolicy.find((p) => p.enabled && p.name === body.name);
      if (!row || !policy) throw DomainError.notFound("errors.notFound");
      const fields = policy.arguments ?? [];
      if (
        fields.some(
          (f) =>
            f.required &&
            (!Object.hasOwn(body.arguments, f.name) || !body.arguments[f.name]?.trim()),
        ) ||
        Object.keys(body.arguments).some((key) => !fields.some((f) => f.name === key))
      )
        throw DomainError.badRequest("errors.mcpPromptArguments");
      const config = await connection(row, actor.userId, signal);
      if (!config) throw DomainError.forbidden("errors.mcpOAuthRequired");
      const { secrets } = config;
      const text = await renderMcpPrompt(config.remote, body.name, body.arguments, signal).catch(
        () => {
          if (config.rejected()) throw DomainError.forbidden("errors.mcpOAuthRequired");
          throw DomainError.badRequest("errors.mcpPromptFailed");
        },
      );
      if (secrets.some((value) => text.includes(value)))
        throw DomainError.badRequest("errors.mcpUnsafeMetadata");
      recordAuditDiff({ meta: { slug: row.slug, prompt: policy.name } });
      return { text };
    },
    async list(actor: AuthzSnapshot, slug?: string): Promise<McpServerItemDto[]> {
      const rows = await db
        .select()
        .from(table)
        .where(and(scopeWhere(actor), slug === undefined ? undefined : eq(table.slug, slug)))
        .orderBy(asc(table.createdAt), asc(table.slug));
      const bindings = await loadBindings(db, actor);
      return rows.map((row) =>
        toDto(
          row,
          bindings((config) => config.mcpServerIds.includes(row.id)),
        ),
      );
    },

    async create(actor: AuthzSnapshot, body: CreateMcpServerBody): Promise<McpServerItemDto> {
      const requiredPermissions = [...new Set(body.requiredPermissions)];
      assertPermissionsWithinActorScope(actor, requiredPermissions);
      const { entries: headerEntries, metadata } = resolveHeaders(body);
      await validateMcpUrl(body.url, metadata.authMode === "header");
      const oauth = await oauthSettings(body, allowedHosts);

      try {
        const created = await db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(table)
            .values({
              slug: body.slug,
              name: body.name,
              description: body.description ?? null,
              transport: body.transport,
              url: body.url,
              authHeadersEncrypted: null,
              ...metadata,
              authMode: oauth.config ? "oauth2" : metadata.authMode,
              oauthConfig: oauth.config,
              requiredPermissions,
              toolPolicy: [],
              timeoutMs: body.timeoutMs,
              status: body.status,
            })
            .returning();

          if (!inserted) {
            throw DomainError.conflict("errors.mcpServerSlugExists", { slug: body.slug });
          }

          if (!oauth.secret && (!headerEntries || !metadata.authHeaderNames.length))
            return inserted;

          const encrypted =
            headerEntries && metadata.authHeaderNames.length
              ? encryptAuthHeaders(headerEntries, fieldCryptoKeyRing, inserted.id)
              : null;
          const [updated] = await tx
            .update(table)
            .set({
              authHeadersEncrypted: encrypted,
              oauthClientSecretEncrypted: encryptSecret(
                oauth.secret,
                inserted.id,
                fieldCryptoKeyRing,
              ),
            })
            .where(eq(table.id, inserted.id))
            .returning();
          return updated ?? inserted;
        });

        recordAuditDiff({ before: null, after: toAuditSnapshot(created) });
        return toDto(created, []);
      } catch (error) {
        if (extractPgErrorCode(error) === "23505") {
          throw DomainError.conflict("errors.mcpServerSlugExists", { slug: body.slug });
        }
        throw error;
      }
    },

    async update(
      actor: AuthzSnapshot,
      slug: string,
      body: UpdateMcpServerBody,
    ): Promise<McpServerItemDto> {
      const existing = await findAccessibleBySlug(actor, slug);
      if (!existing) throw DomainError.notFound("errors.mcpServerNotFound");

      const requiredPermissions = [...new Set(body.requiredPermissions)];
      assertPermissionsWithinActorScope(actor, requiredPermissions);
      const { entries, metadata } = resolveHeaders(body, existing);
      if (body.url !== existing.url && existing.authHeadersEncrypted && entries === undefined)
        throw DomainError.badRequest("validation.mcpAuthHeadersConflict");
      await validateMcpUrl(body.url, metadata.authMode === "header");
      const oauth = await oauthSettings(body, allowedHosts, existing);
      const resetOAuth =
        existing.url !== body.url ||
        !isDeepStrictEqual(existing.oauthConfig, oauth.config) ||
        !!oauth.secret ||
        (oauth.secret === null && !!existing.oauthClientSecretEncrypted);
      // 测试结果只对应当时的连接配置。仅修改工具策略时保留测试时间。
      const connectionChanged =
        resetOAuth ||
        body.transport !== existing.transport ||
        body.timeoutMs !== existing.timeoutMs ||
        !isDeepStrictEqual(metadata.customHeaders, existing.customHeaders) ||
        (entries !== undefined &&
          (existing.authMode === "header" || metadata.authMode === "header"));
      const nextEncrypted =
        entries === undefined
          ? undefined
          : metadata.authHeaderNames.length
            ? encryptAuthHeaders(entries, fieldCryptoKeyRing, existing.id)
            : null;

      const [updated] = await db.transaction(async (tx) => {
        const rows = await tx
          .update(table)
          .set({
            name: body.name,
            description: body.description ?? null,
            transport: body.transport,
            url: body.url,
            ...(connectionChanged ? { lastTestedAt: null, lastTestError: null } : {}),
            ...(entries === undefined
              ? { customHeaders: body.customHeaders }
              : { ...metadata, authHeadersEncrypted: nextEncrypted }),
            authMode: oauth.config ? "oauth2" : metadata.authMode,
            oauthConfig: oauth.config,
            oauthClientSecretEncrypted: encryptSecret(
              oauth.secret,
              existing.id,
              fieldCryptoKeyRing,
            ),
            requiredPermissions,
            resourcePolicy: body.resourcePolicy && [
              ...new Map(body.resourcePolicy.map((r) => [r.uri, r])).values(),
            ],
            promptPolicy: body.promptPolicy && [
              ...new Map(body.promptPolicy.map((p) => [p.name, p])).values(),
            ],
            toolPolicy: dedupeToolPolicy(body.toolPolicy),
            timeoutMs: body.timeoutMs,
            status: body.status,
            updatedAt: new Date(),
          })
          // A concurrent edit must not pair the checked destination with newly stored credentials.
          .where(
            and(
              checkedServer(actor, existing),
              sql`${table.authHeadersEncrypted} is not distinct from ${existing.authHeadersEncrypted}`,
              sql`${table.oauthClientSecretEncrypted} is not distinct from ${existing.oauthClientSecretEncrypted}`,
            ),
          )
          .returning();
        if (rows.length) await checkBoundRoles(tx, actor, "mcpServerIds", existing.id);
        if (rows.length && resetOAuth && existing.oauthConfig)
          await tx
            .delete(schema.agentMcpUserTokens)
            .where(eq(schema.agentMcpUserTokens.serverId, existing.id));
        return rows;
      });

      if (!updated) throw DomainError.notFound("errors.mcpServerNotFound");
      recordAuditDiff({ before: toAuditSnapshot(existing), after: toAuditSnapshot(updated) });
      return toDto(
        updated,
        (await loadBindings(db, actor))((config) => config.mcpServerIds.includes(updated.id)),
      );
    },

    async changeStatus(actor: AuthzSnapshot, slug: string, status: AgentMcpServerRow["status"]) {
      const existing = await findAccessibleBySlug(actor, slug);
      if (!existing) throw DomainError.notFound("errors.mcpServerNotFound");
      const [updated] = await db.transaction(async (tx) => {
        const rows = await tx
          .update(table)
          .set({ status, updatedAt: new Date() })
          .where(checkedServer(actor, existing))
          .returning();
        if (rows.length) await checkBoundRoles(tx, actor, "mcpServerIds", existing.id);
        return rows;
      });
      if (!updated) throw DomainError.notFound("errors.mcpServerNotFound");
      recordAuditDiff({ before: toAuditSnapshot(existing), after: toAuditSnapshot(updated) });
      return toDto(
        updated,
        (await loadBindings(db, actor))((config) => config.mcpServerIds.includes(updated.id)),
      );
    },

    async remove(actor: AuthzSnapshot, slug: string): Promise<{ deleted: true }> {
      const existing = await findAccessibleBySlug(actor, slug);
      if (!existing) throw DomainError.notFound("errors.mcpServerNotFound");
      const [deleted] = await db.transaction(async (tx) => {
        const rows = await tx.delete(table).where(checkedServer(actor, existing)).returning();
        if (rows.length) await checkBoundRoles(tx, actor, "mcpServerIds", existing.id);
        return rows;
      });
      if (!deleted) throw DomainError.notFound("errors.mcpServerNotFound");
      recordAuditDiff({ before: toAuditSnapshot(deleted), after: null });
      return { deleted: true };
    },

    async test(
      actor: AuthzSnapshot,
      slug: string,
      signal?: AbortSignal,
      locale: Locale = DEFAULT_LOCALE,
    ): Promise<TestMcpServerResponseDto> {
      const existing = await findAccessibleBySlug(actor, slug);
      if (!existing) throw DomainError.notFound("errors.mcpServerNotFound");

      const config = await connection(existing, actor.userId, signal);
      const testedAt = new Date();
      const needsAuth = (): TestMcpServerResponseDto => ({
        ok: false,
        authNeeded: true,
        tools: [],
        resources: [],
        prompts: [],
        testedAt: testedAt.toISOString(),
        error: localizeError(locale, "errors.mcpOAuthRequired"),
      });
      if (!config) return needsAuth();
      const { secrets } = config;
      try {
        const discovered = await discoverMcpCapabilities(config.remote, signal);
        // 工具元数据会进入审批策略。若远端返回凭据，直接拒绝，避免改写工具名或参数契约。
        if (containsMcpSecret(discovered, secrets))
          throw DomainError.badRequest("errors.mcpUnsafeMetadata");

        await db
          .update(table)
          .set({ lastTestedAt: testedAt, lastTestError: null, updatedAt: testedAt })
          .where(eq(table.id, existing.id));

        const existingByName = new Map(existing.toolPolicy.map((entry) => [entry.name, entry]));
        const tools = discovered.tools.map((tool) => {
          const current = existingByName.get(tool.name);
          return {
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            enabled: current?.enabled ?? false,
            riskLevel: current?.riskLevel ?? ("write" as const),
            previouslyConfigured: current !== undefined,
          };
        });

        recordAuditDiff({
          meta: { slug: existing.slug, ok: true, discoveredToolCount: tools.length },
        });

        return {
          ok: true,
          testedAt: testedAt.toISOString(),
          error: null,
          tools,
          resources: discovered.resources.map((r) => ({
            ...r,
            ...approval(existing.resourcePolicy.find((p) => p.uri === r.uri)),
          })),
          prompts: discovered.prompts.map((r) => ({
            ...r,
            ...approval(existing.promptPolicy.find((p) => p.name === r.name)),
          })),
        };
      } catch (error) {
        if (config.rejected()) return needsAuth();
        const reason = formatConnectionError(error, locale, secrets);
        logger.warn(
          {
            scope: "agent:mcp",
            slug: existing.slug,
            error: reason,
            errorName: error instanceof Error ? error.name : undefined,
          },
          "MCP tool source connectivity test failed",
        );
        await db
          .update(table)
          .set({ lastTestedAt: testedAt, lastTestError: reason, updatedAt: testedAt })
          .where(eq(table.id, existing.id));

        recordAuditDiff({
          meta: { slug: existing.slug, ok: false, discoveredToolCount: 0, error: reason },
        });

        return {
          ok: false,
          testedAt: testedAt.toISOString(),
          error: reason,
          tools: [],
          resources: [],
          prompts: [],
        };
      }
    },

    async loadRuntimeToolsForActor(
      activeAgentId: string,
      auth: AgentAuthContext,
      signal?: AbortSignal,
      auditOverride?: (event: AgentAuditEvent) => Promise<void>,
      definitionVersionId?: number,
    ): Promise<LoadedMcpTools> {
      const activeRows = await db
        .select()
        .from(table)
        .where(
          and(eq(table.status, "active"), mcpBinding(db, auth, activeAgentId, definitionVersionId)),
        )
        .orderBy(asc(table.slug));

      const configs: McpServerRuntimeConfig[] = [];
      const authNeeded: string[] = [];
      const rejectedBySlug = new Map<string, () => boolean>();
      for (const row of activeRows) {
        if (!hasPermissions(auth.permissions, auth.isSuperAdmin, row.requiredPermissions, "ALL")) {
          continue;
        }
        if (
          !row.toolPolicy.some((entry) => entry.enabled) &&
          !row.resourcePolicy.some((entry) => entry.enabled)
        )
          continue;

        try {
          if (
            row.authMode === "oauth2" &&
            (auth.impersonatedBy || auth.apiKeyId || !auth.sessionId)
          )
            continue;
          const config = await connection(row, auth.userId, signal);
          if (!config) {
            authNeeded.push(row.slug);
            continue;
          }
          if (row.authMode === "oauth2") rejectedBySlug.set(row.slug, config.rejected);
          configs.push({
            ...config.remote,
            secrets: row.authMode === "header" ? config.secrets : undefined,
            authMode: row.authMode,
            requiredPermissions: row.requiredPermissions,
            toolPolicy: row.toolPolicy,
            resourcePolicy: row.resourcePolicy,
          });
        } catch (error) {
          logger.warn(
            {
              scope: "agent:mcp",
              slug: row.slug,
              error: formatConnectionError(error, auth.preferences?.locale),
              errorName: error instanceof Error ? error.name : undefined,
            },
            "Skipping MCP tool source due to URL guard or credential decryption failure",
          );
        }
      }

      if (configs.length === 0) {
        return { tools: [], authNeeded, async close() {} };
      }

      const loaded = await loadMcpToolEntries(configs, auth, {
        signal,
        audit: auditOverride ?? audit,
        onServerError: (slug, err) => {
          if (rejectedBySlug.get(slug)?.()) {
            authNeeded.push(slug);
            return;
          }
          logger.warn(
            {
              scope: "agent:mcp",
              slug,
              error: formatConnectionError(err, auth.preferences?.locale),
              errorName: err instanceof Error ? err.name : undefined,
            },
            "MCP tool source unavailable during chat run; degrading gracefully",
          );
        },
        recheckAuthorization: async (slug, toolName, approvalAuth) => {
          const [current] = await db
            .select({
              status: table.status,
              requiredPermissions: table.requiredPermissions,
              toolPolicy: table.toolPolicy,
            })
            .from(table)
            .where(
              and(
                eq(table.slug, slug),
                mcpBinding(db, approvalAuth, activeAgentId, definitionVersionId),
              ),
            )
            .limit(1);
          if (!current || current.status !== "active") {
            return false;
          }
          if (
            !hasPermissions(
              approvalAuth.permissions,
              approvalAuth.isSuperAdmin,
              current.requiredPermissions,
              "ALL",
            )
          ) {
            return false;
          }
          return current.toolPolicy.some((entry) => entry.name === toolName && entry.enabled);
        },
      });
      return { ...loaded, authNeeded: [...authNeeded, ...(loaded.authNeeded ?? [])] };
    },
  };
}

export async function* rotateMcpAuthHeaders(
  db: Database,
  keyRing: FieldCryptoKeyRing,
  options: { batchSize: number; maxBatches: number; dryRun: boolean },
) {
  function rotate(value: string | null, aad: ReturnType<typeof tokenAad>) {
    if (!value) return;
    const raw = decryptField(value, keyRing, aad);
    if (!isCurrentFieldCiphertext(value, keyRing)) return encryptField(raw, keyRing, aad);
  }
  const tokens = schema.agentMcpUserTokens;
  for (const target of ["agent_mcp_servers", "agent_mcp_user_tokens"] as const) {
    let cursor = 0;
    for (let batch = 0; batch < options.maxBatches; batch++) {
      // 在批次事务内锁住密文，避免轮换覆盖并发的撤销、刷新或密钥替换。
      const progress = await db.transaction(async (tx) => {
        let rotated = 0;
        const rows =
          target === "agent_mcp_servers"
            ? await tx
                .select({
                  id: table.id,
                  headers: table.authHeadersEncrypted,
                  secret: table.oauthClientSecretEncrypted,
                })
                .from(table)
                .where(
                  and(
                    gt(table.id, cursor),
                    or(
                      isNotNull(table.authHeadersEncrypted),
                      isNotNull(table.oauthClientSecretEncrypted),
                    ),
                  ),
                )
                .orderBy(asc(table.id))
                .limit(options.batchSize)
                .for("update")
            : await tx
                .select({ id: tokens.id, payload: tokens.tokenPayloadEncrypted })
                .from(tokens)
                .where(gt(tokens.id, cursor))
                .orderBy(asc(tokens.id))
                .limit(options.batchSize)
                .for("update");
        for (const row of rows) {
          cursor = row.id;
          if ("payload" in row) {
            const tokenPayloadEncrypted = rotate(row.payload, tokenAad(row.id));
            if (!tokenPayloadEncrypted) continue;
            if (!options.dryRun)
              await tx.update(tokens).set({ tokenPayloadEncrypted }).where(eq(tokens.id, row.id));
          } else {
            const authHeadersEncrypted = rotate(row.headers, mcpHeadersAad(row.id));
            const oauthClientSecretEncrypted = rotate(row.secret, secretAad(row.id));
            if (!authHeadersEncrypted && !oauthClientSecretEncrypted) continue;
            if (!options.dryRun)
              await tx
                .update(table)
                .set({ authHeadersEncrypted, oauthClientSecretEncrypted })
                .where(eq(table.id, row.id));
          }
          rotated++;
        }
        return { target, rotated, scanned: rows.length, complete: rows.length < options.batchSize };
      });
      yield progress;
      if (progress.complete) break;
      if (batch + 1 === options.maxBatches) return;
    }
  }
}
