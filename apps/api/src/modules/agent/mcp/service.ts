import { isDeepStrictEqual } from "node:util";

import {
  discoverMcpTools,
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
  type PermissionCode,
  REDACTED_VALUE,
  redactSensitiveText,
} from "@tenson/shared";
import { DEFAULT_LOCALE, type Locale } from "@tenson/shared/i18n";
import { and, arrayContained, asc, eq, gt, isNotNull } from "drizzle-orm";

import { truncateText } from "../../../lib/async-utils";
import { DomainError, extractPgErrorCode, localizeError } from "../../../lib/errors";
import { logger } from "../../../lib/observability";
import { createSafeNetworkFetch, resolveSafeNetworkTarget } from "../../../lib/ssrf";
import { recordAuditDiff } from "../../../middlewares/audit";
import { assertPermissionsWithinActorScope } from "../../authz/governance";
import { assertRegisteredAgents } from "../definitions/access";
import type {
  CreateMcpServerBody,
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
    (clear && authMode === "header")
  ) {
    throw DomainError.badRequest("validation.mcpAuthHeadersConflict");
  }
  let entries = authHeaders;
  if (clear || authMode === "none") entries = {};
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

function requestHeaders(row: AgentMcpServerRow, keyRing: FieldCryptoKeyRing) {
  const credentials = decryptAuthHeaders(row.authHeadersEncrypted, keyRing, row.id);
  return { credentials, headers: { ...row.customHeaders, ...credentials } };
}

function toDto(row: AgentMcpServerRow): McpServerItemDto {
  if (row.authMode === "oauth2") throw DomainError.badRequest("errors.mcpAuthModeUnsupported");
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    transport: row.transport,
    url: row.url,
    authMode: row.authMode,
    authHeaderName: row.authHeaderName,
    customHeaders: row.customHeaders,
    authHeaderNames: [...row.authHeaderNames],
    requiredPermissions: [...row.requiredPermissions],
    agentIds: row.agentIds,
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

function scopeWhere(actor: AuthzSnapshot) {
  if (actor.isSuperAdmin) return undefined;
  return arrayContained(table.requiredPermissions, actor.permissions);
}

function toAuditSnapshot(row: AgentMcpServerRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    transport: row.transport,
    url: row.url,
    authMode: row.authMode,
    authHeaderName: row.authHeaderName,
    customHeaders: row.customHeaders,
    authHeaderNames: [...row.authHeaderNames],
    requiredPermissions: [...row.requiredPermissions],
    agentIds: [...row.agentIds],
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

function scrubHeaderValues(text: string, headers: Record<string, string> | undefined): string {
  if (!headers) return text;
  let scrubbed = text;
  for (const value of Object.values(headers)) {
    const trimmed = value.trim();
    if (trimmed.length > 0 && scrubbed.includes(trimmed)) {
      scrubbed = scrubbed.replaceAll(trimmed, REDACTED_VALUE);
    }
  }
  return scrubbed;
}

function formatConnectionError(
  error: unknown,
  locale: Locale = DEFAULT_LOCALE,
  headers?: Record<string, string>,
): string {
  const domainError = unwrapDomainError(error);
  const rawDetail = domainError
    ? localizeError(locale, domainError.messageKey, domainError.messageParams)
    : error instanceof Error && error.message.trim()
      ? error.message.trim()
      : "Connection failed";
  const redacted = redactSensitiveText(scrubHeaderValues(rawDetail, headers));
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

  async function validateMcpUrl(rawUrl: string) {
    return resolveSafeNetworkTarget(rawUrl, {
      allowedHosts,
      invalidUrlErrorKey: "errors.mcpUrlInvalid",
      blockedUrlErrorKey: "errors.mcpUrlBlocked",
    });
  }

  async function findAccessibleBySlug(actor: AuthzSnapshot, slug: string) {
    const scope = scopeWhere(actor);
    const whereClause = scope ? and(eq(table.slug, slug), scope) : eq(table.slug, slug);
    const [row] = await db.select().from(table).where(whereClause).limit(1);
    return row ?? null;
  }

  return {
    async list(actor: AuthzSnapshot, slug?: string): Promise<McpServerItemDto[]> {
      const rows = await db
        .select()
        .from(table)
        .where(and(scopeWhere(actor), slug === undefined ? undefined : eq(table.slug, slug)))
        .orderBy(asc(table.createdAt), asc(table.slug));
      return rows.map(toDto);
    },

    async create(actor: AuthzSnapshot, body: CreateMcpServerBody): Promise<McpServerItemDto> {
      const requiredPermissions = [...new Set(body.requiredPermissions)];
      assertPermissionsWithinActorScope(actor, requiredPermissions);
      await validateMcpUrl(body.url);
      const { entries: headerEntries, metadata } = resolveHeaders(body);

      try {
        const created = await db.transaction(async (tx) => {
          await assertRegisteredAgents(tx, body.agentIds);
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
              requiredPermissions,
              agentIds: body.agentIds,
              toolPolicy: [],
              timeoutMs: body.timeoutMs,
              status: body.status,
            })
            .returning();

          if (!inserted) {
            throw DomainError.conflict("errors.mcpServerSlugExists", { slug: body.slug });
          }

          if (!headerEntries || !metadata.authHeaderNames.length) return inserted;

          const encrypted = encryptAuthHeaders(headerEntries, fieldCryptoKeyRing, inserted.id);
          const [updated] = await tx
            .update(table)
            .set({ authHeadersEncrypted: encrypted })
            .where(eq(table.id, inserted.id))
            .returning();
          return updated ?? inserted;
        });

        recordAuditDiff({ before: null, after: toAuditSnapshot(created) });
        return toDto(created);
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
      await validateMcpUrl(body.url);

      const { entries, metadata } = resolveHeaders(body, existing);
      // 测试结果只对应当时的连接配置。仅修改工具策略时保留测试时间。
      const connectionChanged =
        body.url !== existing.url ||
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
        await assertRegisteredAgents(tx, body.agentIds);
        return tx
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
            requiredPermissions,
            agentIds: body.agentIds,
            toolPolicy: dedupeToolPolicy(body.toolPolicy),
            timeoutMs: body.timeoutMs,
            status: body.status,
            updatedAt: new Date(),
          })
          .where(and(eq(table.id, existing.id), scopeWhere(actor)))
          .returning();
      });

      if (!updated) throw DomainError.notFound("errors.mcpServerNotFound");
      recordAuditDiff({ before: toAuditSnapshot(existing), after: toAuditSnapshot(updated) });
      return toDto(updated);
    },

    async changeStatus(actor: AuthzSnapshot, slug: string, status: AgentMcpServerRow["status"]) {
      const existing = await findAccessibleBySlug(actor, slug);
      if (!existing) throw DomainError.notFound("errors.mcpServerNotFound");
      const [updated] = await db
        .update(table)
        .set({ status, updatedAt: new Date() })
        .where(and(eq(table.id, existing.id), scopeWhere(actor)))
        .returning();
      if (!updated) throw DomainError.notFound("errors.mcpServerNotFound");
      recordAuditDiff({ before: toAuditSnapshot(existing), after: toAuditSnapshot(updated) });
      return toDto(updated);
    },

    async remove(actor: AuthzSnapshot, slug: string): Promise<{ deleted: true }> {
      const existing = await findAccessibleBySlug(actor, slug);
      if (!existing) throw DomainError.notFound("errors.mcpServerNotFound");
      await db.delete(table).where(eq(table.id, existing.id));
      recordAuditDiff({ before: toAuditSnapshot(existing), after: null });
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

      const target = await validateMcpUrl(existing.url);
      const { headers, credentials } = requestHeaders(existing, fieldCryptoKeyRing);
      const safeFetch = createSafeNetworkFetch({
        initialTarget: target,
        allowedHosts,
        invalidUrlErrorKey: "errors.mcpUrlInvalid",
        blockedUrlErrorKey: "errors.mcpUrlBlocked",
      });
      const testedAt = new Date();

      try {
        const discovered = await discoverMcpTools(
          {
            slug: existing.slug,
            transport: existing.transport,
            url: existing.url,
            headers,
            fetch: safeFetch,
            timeoutMs: existing.timeoutMs,
          },
          signal,
        );

        // 工具元数据会进入审批策略。若远端返回凭据，直接拒绝，避免改写工具名或参数契约。
        if (credentials) {
          const metadata = JSON.stringify(discovered);
          if (
            Object.values(credentials).some((value) =>
              metadata.includes(JSON.stringify(value).slice(1, -1)),
            )
          ) {
            throw DomainError.badRequest("errors.mcpUnsafeMetadata");
          }
        }

        await db
          .update(table)
          .set({ lastTestedAt: testedAt, lastTestError: null, updatedAt: testedAt })
          .where(eq(table.id, existing.id));

        const existingByName = new Map(existing.toolPolicy.map((entry) => [entry.name, entry]));
        const tools = discovered.map((tool) => {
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
        };
      } catch (error) {
        const reason = formatConnectionError(error, locale, credentials);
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
        };
      }
    },

    async loadRuntimeToolsForActor(
      activeAgentId: string,
      auth: AgentAuthContext,
      signal?: AbortSignal,
    ): Promise<LoadedMcpTools> {
      const activeRows = await db
        .select()
        .from(table)
        .where(eq(table.status, "active"))
        .orderBy(asc(table.slug));

      const configs: McpServerRuntimeConfig[] = [];
      const headersBySlug = new Map<string, Record<string, string>>();
      for (const row of activeRows) {
        if (!row.agentIds.includes(activeAgentId)) continue;
        if (!hasPermissions(auth.permissions, auth.isSuperAdmin, row.requiredPermissions, "ALL")) {
          continue;
        }
        if (!row.toolPolicy.some((entry) => entry.enabled)) continue;

        try {
          const target = await validateMcpUrl(row.url);
          const { headers, credentials } = requestHeaders(row, fieldCryptoKeyRing);
          if (credentials) headersBySlug.set(row.slug, credentials);
          configs.push({
            slug: row.slug,
            transport: row.transport,
            url: row.url,
            headers,
            fetch: createSafeNetworkFetch({
              initialTarget: target,
              allowedHosts,
              invalidUrlErrorKey: "errors.mcpUrlInvalid",
              blockedUrlErrorKey: "errors.mcpUrlBlocked",
            }),
            timeoutMs: row.timeoutMs,
            requiredPermissions: row.requiredPermissions as readonly PermissionCode[],
            toolPolicy: row.toolPolicy,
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
        return { tools: [], async close() {} };
      }

      return loadMcpToolEntries(configs, auth, {
        signal,
        audit,
        onServerError: (slug, err) => {
          logger.warn(
            {
              scope: "agent:mcp",
              slug,
              error: formatConnectionError(err, auth.preferences?.locale, headersBySlug.get(slug)),
              errorName: err instanceof Error ? err.name : undefined,
            },
            "MCP tool source unavailable during chat run; degrading gracefully",
          );
        },
        recheckAuthorization: async (slug, toolName, approvalAuth) => {
          const [current] = await db
            .select({
              status: table.status,
              agentIds: table.agentIds,
              requiredPermissions: table.requiredPermissions,
              toolPolicy: table.toolPolicy,
            })
            .from(table)
            .where(eq(table.slug, slug))
            .limit(1);
          if (
            !current ||
            current.status !== "active" ||
            !current.agentIds.includes(activeAgentId)
          ) {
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
    },
  };
}

export async function* rotateMcpAuthHeaders(
  db: Database,
  keyRing: FieldCryptoKeyRing,
  options: { batchSize: number; maxBatches: number; dryRun: boolean },
) {
  let cursor = 0;
  let batches = 0;
  while (batches < options.maxBatches) {
    const rows = await db
      .select({ id: table.id, authHeadersEncrypted: table.authHeadersEncrypted })
      .from(table)
      .where(and(gt(table.id, cursor), isNotNull(table.authHeadersEncrypted)))
      .orderBy(asc(table.id))
      .limit(options.batchSize);

    if (rows.length === 0) {
      yield { target: "agent_mcp_servers", rotated: 0, scanned: 0, complete: true };
      return;
    }

    let rotated = 0;
    for (const row of rows) {
      cursor = row.id;
      if (
        !row.authHeadersEncrypted ||
        isCurrentFieldCiphertext(row.authHeadersEncrypted, keyRing)
      ) {
        continue;
      }
      rotated += 1;
      if (!options.dryRun) {
        const plaintext = decryptField(row.authHeadersEncrypted, keyRing, mcpHeadersAad(row.id));
        const reencrypted = encryptField(plaintext, keyRing, mcpHeadersAad(row.id));
        await db
          .update(table)
          .set({ authHeadersEncrypted: reencrypted })
          .where(eq(table.id, row.id));
      }
    }

    batches += 1;
    const complete = rows.length < options.batchSize;
    yield { target: "agent_mcp_servers", rotated, scanned: rows.length, complete };
    if (complete) return;
  }
}
