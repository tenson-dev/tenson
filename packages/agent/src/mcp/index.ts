import type { AnyTool } from "@tanstack/ai";
import { createMCPClient, type MCPClient } from "@tanstack/ai-mcp";
import type { AuditLogPayload, McpToolPolicyEntry } from "@workspace/db";
import {
  hasPermissions,
  PERMISSIONS,
  redactSensitiveData,
  type PermissionCode,
} from "@workspace/shared";

import { approvalSchema } from "../interrupts";
import type { AgentAuditEvent } from "../server/approval";
import type { AgentAuthContext, AgentToolEntry } from "../server/registry";

export type RemoteMcpTransport = "http" | "sse";

export interface McpServerConnectionConfig {
  readonly slug: string;
  readonly transport: RemoteMcpTransport;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs: number;
}

export interface McpServerRuntimeConfig extends McpServerConnectionConfig {
  readonly requiredPermissions: readonly PermissionCode[];
  readonly toolPolicy: readonly McpToolPolicyEntry[];
}

export interface DiscoveredMcpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface LoadMcpToolEntriesOptions {
  readonly signal?: AbortSignal;
  readonly basePermission?: PermissionCode;
  readonly audit?: (event: AgentAuditEvent) => Promise<void>;
  readonly onServerError?: (slug: string, error: unknown) => void;
  readonly recheckAuthorization?: (
    slug: string,
    toolName: string,
    auth: AgentAuthContext,
  ) => Promise<boolean>;
}

export interface LoadedMcpTools {
  readonly tools: readonly AgentToolEntry[];
  readonly close: () => Promise<void>;
}

const DEFAULT_CLIENT_NAME = "tanstack-admin-agent";
const DEFAULT_CLIENT_VERSION = "1.0.0";

export function formatMcpToolName(slug: string, toolName: string): string {
  return `mcp__${slug}__${toolName}`;
}

function assertRemoteTransport(transport: string): asserts transport is RemoteMcpTransport {
  if (transport !== "http" && transport !== "sse") {
    throw new Error(`Unsupported MCP transport "${transport}". Only "http" and "sse" are allowed.`);
  }
}

function combineSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function createSessionTrackingFetch(config: McpServerConnectionConfig) {
  const baseFetch = config.fetch ?? fetch;
  let sessionId: string | undefined;
  const trackedFetch: typeof fetch = async (input, init) => {
    const response = await baseFetch(input, init);
    const nextSessionId = response.headers.get("mcp-session-id");
    if (nextSessionId) sessionId = nextSessionId;
    return response;
  };
  return {
    fetch: trackedFetch,
    async terminate() {
      if (config.transport !== "http" || !sessionId) return;
      await baseFetch(config.url, {
        method: "DELETE",
        headers: {
          ...config.headers,
          "Mcp-Session-Id": sessionId,
        },
        signal: AbortSignal.timeout(Math.min(config.timeoutMs, 2_000)),
      }).catch(() => undefined);
    },
  };
}

function buildTransportConfig(config: McpServerConnectionConfig, fetchImpl: typeof fetch) {
  assertRemoteTransport(config.transport);
  const headers =
    config.headers && Object.keys(config.headers).length > 0 ? { ...config.headers } : undefined;
  return {
    type: config.transport,
    url: config.url,
    ...(headers ? { headers } : {}),
    fetch: fetchImpl,
  } as const;
}

function normalizeInputSchema(schema: unknown): Record<string, unknown> {
  if (schema && typeof schema === "object" && !Array.isArray(schema)) {
    const obj = schema as Record<string, unknown>;
    return {
      ...obj,
      type: typeof obj.type === "string" ? obj.type : "object",
      properties:
        obj.properties && typeof obj.properties === "object" && !Array.isArray(obj.properties)
          ? obj.properties
          : {},
    };
  }
  return { type: "object", properties: {} };
}

/**
 * Connects to a remote HTTP or SSE MCP server with a bounded timeout, discovers all exposed tools,
 * and always closes the client in `finally`.
 */
export async function discoverMcpTools(
  config: McpServerConnectionConfig,
  signal?: AbortSignal,
): Promise<DiscoveredMcpTool[]> {
  const boundedSignal = combineSignal(config.timeoutMs, signal);
  const session = createSessionTrackingFetch(config);
  const client = await createMCPClient({
    transport: buildTransportConfig(config, session.fetch),
    name: DEFAULT_CLIENT_NAME,
    version: DEFAULT_CLIENT_VERSION,
    signal: boundedSignal,
    requestOptions: { timeout: config.timeoutMs },
  });
  try {
    const discovered = await client.tools({ signal: boundedSignal });
    return discovered.map((tool) => ({
      name: tool.metadata.mcp.serverToolName,
      description: tool.description ?? "",
      inputSchema: normalizeInputSchema(tool.inputSchema),
    }));
  } finally {
    await session.terminate();
    await client.close().catch(() => undefined);
  }
}

/**
 * Connects to all eligible remote MCP servers for a single chat run, filters discovered tools
 * strictly against each server's administrator-approved `toolPolicy`, namespaces them as
 * `mcp__<slug>__<toolName>`, attaches RBAC + audit + HITL approval policies, isolates single-server
 * connection failures, and returns a `close()` disposer that closes all opened MCP clients.
 */
export async function loadMcpToolEntries(
  configs: readonly McpServerRuntimeConfig[],
  auth: AgentAuthContext,
  options: LoadMcpToolEntriesOptions = {},
): Promise<LoadedMcpTools> {
  const basePermission = options.basePermission ?? PERMISSIONS.AGENT_CHAT;
  const openedClients: Array<{ client: MCPClient; terminate: () => Promise<void> }> = [];
  const entries: AgentToolEntry[] = [];
  const seenNames = new Set<string>();

  const eligible = configs.filter((server) => {
    if (!hasPermissions(auth.permissions, auth.isSuperAdmin, server.requiredPermissions, "ALL")) {
      return false;
    }
    return server.toolPolicy.some((policy) => policy.enabled);
  });

  await Promise.all(
    eligible.map(async (server) => {
      let client: MCPClient | undefined;
      let terminate: (() => Promise<void>) | undefined;
      try {
        const approvedByName = new Map(
          server.toolPolicy.filter((item) => item.enabled).map((item) => [item.name, item]),
        );

        const boundedSignal = combineSignal(server.timeoutMs, options.signal);
        const session = createSessionTrackingFetch(server);
        terminate = () => session.terminate();
        client = await createMCPClient({
          transport: buildTransportConfig(server, session.fetch),
          name: DEFAULT_CLIENT_NAME,
          version: DEFAULT_CLIENT_VERSION,
          signal: boundedSignal,
          requestOptions: { timeout: server.timeoutMs },
          toolFilter: (def) => approvedByName.has(def.name),
          toolName: (def) => formatMcpToolName(server.slug, def.name),
          needsApproval: (def) => approvedByName.get(def.name)?.riskLevel === "write",
        });

        const serverTools = await client.tools({ signal: boundedSignal });
        if (serverTools.length === 0) {
          await terminate();
          await client.close().catch(() => undefined);
          return;
        }

        openedClients.push({ client, terminate });
        const [primaryPermission, ...extraPermissions] =
          server.requiredPermissions.length > 0 ? server.requiredPermissions : [basePermission];
        const additionalPermissions =
          server.requiredPermissions.length > 0
            ? ([basePermission, ...extraPermissions].filter(
                (perm, idx, arr) => perm !== primaryPermission && arr.indexOf(perm) === idx,
              ) as readonly PermissionCode[])
            : undefined;

        for (const rawTool of serverTools) {
          const nativeName = rawTool.metadata.mcp.serverToolName;
          const policy = approvedByName.get(nativeName);
          if (!policy?.enabled) continue;

          const namespaced = formatMcpToolName(server.slug, nativeName);
          if (seenNames.has(namespaced)) continue;
          seenNames.add(namespaced);

          const isWrite = policy.riskLevel === "write";
          const auditAction = `agent:mcp:invoke`;
          const originalExecute = rawTool.execute;

          const wrappedExecute: AnyTool["execute"] = async (args, ctx) => {
            if (!originalExecute) {
              throw new Error(`MCP tool "${namespaced}" has no executor.`);
            }
            const start = Date.now();
            const runtimeAuth = (ctx?.context as AgentAuthContext | undefined) ?? auth;
            if (
              !hasPermissions(
                runtimeAuth.permissions,
                runtimeAuth.isSuperAdmin,
                server.requiredPermissions,
                "ALL",
              )
            ) {
              throw new Error("FORBIDDEN");
            }

            let statusCode = 200;
            try {
              const result = await originalExecute(args, ctx);
              if (isWrite && ctx?.toolCallId && runtimeAuth.recordCommitted) {
                runtimeAuth.recordCommitted(ctx.toolCallId, {
                  meta: {
                    mcpServer: server.slug,
                    mcpTool: nativeName,
                    riskLevel: policy.riskLevel,
                    args: redactSensitiveData(args),
                  },
                });
              }
              return result;
            } catch (error) {
              statusCode = 500;
              throw error;
            } finally {
              // Write tools with needsApproval are audited by approvalMiddleware (with interruptId).
              // Record read-only MCP invocations directly so all external tool calls are audited.
              if (!isWrite && options.audit) {
                const payload = redactSensitiveData({
                  meta: {
                    mcpServer: server.slug,
                    mcpTool: nativeName,
                    riskLevel: policy.riskLevel,
                    threadId: runtimeAuth.agentRun?.threadId,
                    runId: runtimeAuth.agentRun?.runId,
                    toolCallId: ctx?.toolCallId,
                    args,
                  },
                }) as AuditLogPayload;
                await options
                  .audit({
                    userId: runtimeAuth.userId,
                    apiKeyId: runtimeAuth.apiKeyId,
                    sessionId: runtimeAuth.sessionId,
                    impersonatedBy: runtimeAuth.impersonatedBy,
                    ip: runtimeAuth.ip,
                    action: auditAction,
                    statusCode,
                    durationMs: Date.now() - start,
                    payload,
                  })
                  .catch((auditErr) => options.onServerError?.(server.slug, auditErr));
              }
            }
          };

          const tool: AnyTool = {
            ...rawTool,
            name: namespaced,
            inputSchema: normalizeInputSchema(rawTool.inputSchema),
            execute: wrappedExecute,
            ...(isWrite ? { needsApproval: true, approvalSchema } : { needsApproval: false }),
          };

          entries.push({
            permission: primaryPermission!,
            additionalPermissions,
            riskLevel: isWrite ? "write" : "read",
            auditAction,
            authorizeApproval: isWrite
              ? async (approvalAuth) => {
                  if (approvalAuth.impersonatedBy) return false;
                  if (
                    !hasPermissions(
                      approvalAuth.permissions,
                      approvalAuth.isSuperAdmin,
                      server.requiredPermissions,
                      "ALL",
                    )
                  ) {
                    return false;
                  }
                  if (options.recheckAuthorization) {
                    return options.recheckAuthorization(server.slug, nativeName, approvalAuth);
                  }
                  return true;
                }
              : undefined,
            tool,
          });
        }
      } catch (error) {
        if (terminate) {
          await terminate();
        }
        if (client) {
          await client.close().catch(() => undefined);
        }
        options.onServerError?.(server.slug, error);
      }
    }),
  );

  let closed = false;
  return {
    tools: entries,
    async close() {
      if (closed) return;
      closed = true;
      await Promise.allSettled(
        openedClients.map(async ({ client, terminate }) => {
          await terminate();
          await client.close();
        }),
      );
    },
  };
}
