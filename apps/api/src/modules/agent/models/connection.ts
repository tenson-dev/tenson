import { addAbortListener } from "node:events";

import type { FieldCryptoKeyRing, schema } from "@tenson/db";

import { DomainError } from "../../../lib/errors";
import {
  assertSafeNetworkUrl,
  createSafeNetworkFetch,
  isHostAllowlisted,
} from "../../../lib/infra/ssrf";
import { decryptCredential } from "./credentials";
import { DEFAULT_OLLAMA_BASE_URL, providers } from "./providers/catalog";
import type { AgentModelConnectionBody } from "./schema";

export type RemoteConnection = Omit<AgentModelConnectionBody, "name">;

export type ModelAccess = ReturnType<typeof modelAccess>;

export function modelAccess(
  fieldCryptoKeyRing: FieldCryptoKeyRing,
  allowedHosts: readonly string[] = [],
  ollamaBaseUrl = DEFAULT_OLLAMA_BASE_URL,
) {
  const localEndpoint = ollamaBaseUrl + "/v1";
  const defaultLocalEndpoint = DEFAULT_OLLAMA_BASE_URL + "/v1";
  // 内置 Ollama 默认允许访问部署指定的本机地址；若配置了多节点内网 Ollama，则仅放行 AI_MODEL_ALLOWED_HOSTS 中明确授权的 /v1 端点。
  function hostsFor(connection: RemoteConnection) {
    if (connection.provider !== "ollama") return allowedHosts;
    if (connection.apiKey) throw DomainError.badRequest("errors.agentModelConnectionInvalid");
    const parsed = URL.parse(connection.baseUrl);
    const normalizedPath = parsed?.pathname.replace(/\/$/, "");
    if (!parsed || normalizedPath !== "/v1")
      throw DomainError.badRequest("errors.agentModelConnectionInvalid");
    if (connection.baseUrl.replace(/\/$/, "") === localEndpoint) {
      return [new URL(ollamaBaseUrl).host];
    }
    if (!isHostAllowlisted(parsed, allowedHosts)) {
      throw DomainError.badRequest("errors.agentModelConnectionInvalid");
    }
    return allowedHosts;
  }
  function remote(
    connection: typeof schema.agentModelConnections.$inferSelect | RemoteConnection,
    useKey = true,
  ): RemoteConnection {
    const { provider, baseUrl, accountId, gatewayId } = connection;
    // 默认 Ollama 来源跟随部署地址；若管理员配置了显式多节点地址，则保留其自定义端点且绝不发送密钥。
    if (provider === "ollama" && "apiKeyEncrypted" in connection) {
      const normalized = baseUrl.replace(/\/$/, "");
      const effectiveBaseUrl =
        !normalized || normalized === defaultLocalEndpoint || normalized === localEndpoint
          ? localEndpoint
          : normalized;
      return { provider, baseUrl: effectiveBaseUrl, accountId: "", gatewayId: "" };
    }
    const apiKey = !useKey
      ? undefined
      : "apiKeyEncrypted" in connection
        ? connection.apiKeyEncrypted
          ? decryptCredential(connection.apiKeyEncrypted, connection.id, fieldCryptoKeyRing)
          : undefined
        : connection.apiKey;
    return { provider, baseUrl, accountId, gatewayId, apiKey };
  }

  return { ollamaBaseUrl, localEndpoint, hostsFor, remote };
}

function hasCustomEndpoint(provider: string) {
  return provider === "custom" || provider === "ollama";
}

export function connectionBase(
  { provider, baseUrl, accountId, gatewayId, apiKey }: RemoteConnection,
  allowedHosts: readonly string[],
) {
  const preset = providers.find(({ id }) => id === provider);
  const url = URL.parse(baseUrl);
  if (
    !url ||
    baseUrl.includes("?") ||
    baseUrl.includes("#") ||
    (apiKey && url.protocol === "http:" && !isHostAllowlisted(url, allowedHosts)) ||
    (provider !== "cloudflare" && (accountId || gatewayId))
  ) {
    throw new Error("Invalid model connection");
  }
  const base = url.href.replace(/\/$/, "");
  if (provider === "neon") {
    // Neon assigns a dedicated AI Gateway to each branch, unlike the shared hosts below.
    if (!/^https:\/\/br-[a-z0-9-]+-api\.ai\.[a-z0-9-]+\.[a-z0-9-]+\.aws\.neon\.tech$/.test(base)) {
      throw new Error("Invalid Neon gateway");
    }
    return `${base}/v1`;
  }
  // The network allowlist can permit a private gateway, but it must never redirect a vendor credential.
  if (!preset || (!hasCustomEndpoint(provider) && base !== preset.baseUrl)) {
    throw new Error("Invalid model provider endpoint");
  }
  if (provider === "cloudflare") {
    if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-z0-9-]+$/i.test(gatewayId)) {
      throw new Error("Invalid Cloudflare account or gateway");
    }
    return `${base}/${accountId}/ai/v1`;
  }
  return base;
}

export async function assertModelConnection(
  input: RemoteConnection,
  allowedHosts: readonly string[],
): Promise<void> {
  const base = connectionBase(input, allowedHosts);
  // Fixed vendor endpoints can be saved offline. Every outbound request still checks and pins DNS.
  if (hasCustomEndpoint(input.provider)) await assertSafeNetworkUrl(base, { allowedHosts });
}

export function modelHeaders({ apiKey, provider, gatewayId }: RemoteConnection) {
  const headers = new Headers();
  if (apiKey) {
    if (provider === "anthropic") {
      headers.set("x-api-key", apiKey);
      headers.set("anthropic-version", "2026-10-21");
    } else {
      headers.set("authorization", `Bearer ${apiKey}`);
    }
    if (provider === "lovable") {
      headers.set("lovable-api-key", apiKey);
      headers.set("x-lovable-aig-sdk", "tanstack-ai");
    }
  }
  if (provider === "cloudflare") headers.set("cf-aig-gateway-id", gatewayId);

  return headers;
}

// Keep one deadline for all pages. DNS can outlive the HTTP abort signal.
export function modelRequest(allowedHosts: readonly string[], signal?: AbortSignal) {
  const send = createSafeNetworkFetch({ allowedHosts });
  const deadline = AbortSignal.timeout(15_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  return async (request: Request, maxBytes: number): Promise<unknown> => {
    stop.throwIfAborted();
    const cancelled = Promise.withResolvers<never>();
    using _ = addAbortListener(stop, () => cancelled.reject(stop.reason));
    const response = await Promise.race([send(request, { signal: stop }), cancelled.promise]);
    return readResult(response, maxBytes);
  };
}

export class InvalidModelResponse extends Error {}

export class ModelHttpError extends Error {
  constructor(readonly status: number) {
    super("No model response");
  }
}

async function readResult(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new ModelHttpError(response.status);
  }

  if (!response.body) throw new InvalidModelResponse();

  // A gateway can stream without Content-Length. Stop reading before buffering an unbounded reply.
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new InvalidModelResponse("Oversized model response");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
