import type { AnyTool } from "@tanstack/ai";
import { createMCPClient, type MCPClient } from "@tanstack/ai-mcp";
import type { AuditLogPayload, McpToolPolicyEntry, McpResourcePolicyEntry } from "@tenson/db";
import {
  hasPermissions,
  PERMISSIONS,
  redactSensitiveData,
  type PermissionCode,
} from "@tenson/shared";

import { approvalSchema } from "../interrupts";
import type { AgentAuditEvent } from "../server/interrupts/approval";
import type { AgentAuthContext, AgentToolEntry } from "../server/tools/registry";

export type RemoteMcpTransport = "http" | "sse";

export interface McpServerConnectionConfig {
  readonly slug: string;
  readonly transport: RemoteMcpTransport;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly bearer?: { readonly userId: string; readonly accessToken: string };
  readonly fetch?: typeof fetch;
  readonly timeoutMs: number;
}

export interface McpServerRuntimeConfig extends McpServerConnectionConfig {
  readonly requiredPermissions: readonly PermissionCode[];
  /** Runtime-only values to reject if the remote server reflects a credential. */
  readonly secrets?: readonly string[];
  readonly authMode?: "none" | "header" | "oauth2";
  readonly resourcePolicy?: readonly McpResourcePolicyEntry[];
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
  readonly authNeeded?: readonly string[];
  readonly tools: readonly AgentToolEntry[];
  readonly close: () => Promise<void>;
}

const DEFAULT_CLIENT_NAME = "tenson-agent";
const DEFAULT_CLIENT_VERSION = "1.0.0";

export function formatMcpToolName(slug: string, toolName: string): string {
  return `mcp__${slug}__${toolName}`;
}

export function containsMcpSecret(value: unknown, secrets: readonly string[]): boolean {
  if (!secrets.length) return false;
  const serialized = JSON.stringify(value);
  // Match the JSON representation too, including quotes and backslashes inside credentials.
  return secrets.some((secret) => serialized?.includes(JSON.stringify(secret).slice(1, -1)));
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

function transportHeaders(config: McpServerConnectionConfig) {
  return config.bearer
    ? { ...config.headers, Authorization: "Bearer " + config.bearer.accessToken }
    : config.headers;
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
          ...transportHeaders(config),
          "Mcp-Session-Id": sessionId,
        },
        signal: AbortSignal.timeout(Math.min(config.timeoutMs, 2_000)),
      }).catch(() => undefined);
    },
  };
}

function buildTransportConfig(config: McpServerConnectionConfig, fetchImpl: typeof fetch) {
  assertRemoteTransport(config.transport);
  const headers = transportHeaders(config);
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

async function withMcpClient<T>(
  config: McpServerConnectionConfig,
  signal: AbortSignal | undefined,
  run: (client: MCPClient, signal: AbortSignal) => Promise<T>,
): Promise<T> {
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
    return await run(client, boundedSignal);
  } finally {
    await session.terminate();
    await client.close().catch(() => undefined);
  }
}

export function renderMcpPrompt(
  config: McpServerConnectionConfig,
  name: string,
  args: Record<string, string>,
  signal?: AbortSignal,
) {
  return withMcpClient(config, signal, async (client, signal) => {
    const { messages } = await client.getPrompt(name, args, { signal });
    // 模板只填入待编辑的草稿，不允许远程角色或附件变成会话指令。
    return messages
      .map(({ content }) => {
        if (content.type !== "text") throw new Error("Unsupported MCP prompt content");
        return content.text;
      })
      .join("\n\n");
  });
}

export function discoverMcpCapabilities(config: McpServerConnectionConfig, signal?: AbortSignal) {
  return withMcpClient(config, signal, async (client, signal) => {
    const [tools, resources, prompts] = await Promise.all([
      client.capabilities.tools ? client.tools({ signal }) : [],
      client.capabilities.resources ? client.resources({ signal }) : [],
      client.capabilities.prompts ? client.prompts({ signal }) : [],
    ]);
    return {
      tools: tools.map((tool) => ({
        name: tool.metadata.mcp.serverToolName,
        description: tool.description ?? "",
        inputSchema: normalizeInputSchema(tool.inputSchema),
      })),
      resources: resources.map(({ uri, name, description, mimeType }) => ({
        uri,
        name,
        description,
        mimeType,
      })),
      prompts: prompts.map(({ name, description, arguments: args }) => ({
        name,
        description,
        arguments: args?.map(({ name, description, required }) => ({
          name,
          description,
          required,
        })),
      })),
    };
  });
}
export async function discoverMcpTools(
  config: McpServerConnectionConfig,
  signal?: AbortSignal,
): Promise<DiscoveredMcpTool[]> {
  return (await discoverMcpCapabilities(config, signal)).tools;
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
  const authNeeded: string[] = [];

  const eligible = configs.filter((server) => {
    if (!hasPermissions(auth.permissions, auth.isSuperAdmin, server.requiredPermissions, "ALL")) {
      return false;
    }
    if (server.authMode === "oauth2") {
      if (auth.impersonatedBy || auth.apiKeyId || !auth.sessionId) return false;
      if (server.bearer?.userId !== auth.userId) {
        authNeeded.push(server.slug);
        return false;
      }
    }
    return (
      server.toolPolicy.some((policy) => policy.enabled) ||
      server.resourcePolicy?.some((p) => p.enabled)
    );
  });

  await Promise.all(
    eligible.map(async (server) => {
      const secrets = [...(server.secrets ?? [])];
      if (server.bearer) secrets.push(server.bearer.accessToken);
      const authenticated = server.authMode === "header" || server.authMode === "oauth2";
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

        const serverTools: Array<{ rawTool: AnyTool; policy: McpToolPolicyEntry }> = [];
        const uris = server.resourcePolicy?.filter((r) => r.enabled).map((r) => r.uri) ?? [];
        if (uris.length && client.capabilities.resources) {
          const reader = client;
          const name = "read_resource";
          // 同名远程工具不能接管本地只读入口，也不能继承其免审批策略。
          serverTools.push({
            policy: { name, riskLevel: "read", enabled: true },
            rawTool: {
              name,
              description: "Read an approved MCP resource by exact URI",
              inputSchema: {
                type: "object",
                properties: { uri: { type: "string", enum: uris } },
                required: ["uri"],
                additionalProperties: false,
              },
              execute: async ({ uri }: { uri: string }) => {
                if (!uris.includes(uri)) throw new Error("FORBIDDEN");
                const { contents } = await reader.readResource(uri, {
                  signal: combineSignal(server.timeoutMs, options.signal),
                });
                return contents.filter((item) => item.uri === uri);
              },
            },
          });
        }
        if (approvedByName.size && client.capabilities.tools) {
          for (const rawTool of await client.tools({ signal: boundedSignal })) {
            const policy = approvedByName.get(rawTool.metadata.mcp.serverToolName);
            if (containsMcpSecret([rawTool.description, rawTool.inputSchema], secrets))
              throw new Error("Unsafe MCP metadata");
            if (policy) serverTools.push({ rawTool, policy });
          }
        }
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

        for (const { rawTool, policy } of serverTools) {
          const nativeName = policy.name;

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
              server.authMode === "oauth2" &&
              (runtimeAuth.impersonatedBy ||
                runtimeAuth.apiKeyId ||
                runtimeAuth.userId !== auth.userId)
            )
              throw new Error("FORBIDDEN");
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
              if (containsMcpSecret(result, secrets)) throw new Error("Unsafe MCP response");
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
              if (authenticated) throw new Error("MCP request failed");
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
            evidence: { kind: "mcp" },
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
        options.onServerError?.(
          server.slug,
          authenticated ? new Error("MCP request failed") : error,
        );
      }
    }),
  );

  let closed = false;
  return {
    tools: entries,
    authNeeded,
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
