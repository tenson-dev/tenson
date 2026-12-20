import { hasDuplicateMcpHeaders, mcpHeaderValue, mcpCustomHeaderName } from "@tenson/shared";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const httpTypes = new Set([
  "http",
  "http-streamable",
  "streamable-http",
  "streamableHttp",
  "streamable_http",
]);

function explicitTransport(value: unknown) {
  if (value === "sse") return "sse";
  if (typeof value === "string" && httpTypes.has(value)) return "http";
}

export function parseMcpJson(text: string) {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return { error: "invalidJson" } as const;
  }
  if (!isObject(root)) return { error: "invalidJson" } as const;

  let server = root;
  let name = typeof root.name === "string" ? root.name : undefined;
  let multiple = false;
  if (Object.hasOwn(root, "mcpServers")) {
    if (!isObject(root.mcpServers)) return { error: "invalidJson" } as const;
    const entries = Object.entries(root.mcpServers);
    const first = entries[0];
    if (!first || !first[0].trim() || !isObject(first[1])) return { error: "invalidJson" } as const;
    name = first[0];
    server = first[1];
    multiple = entries.length > 1;
  }
  if (Object.hasOwn(server, "command") || server.type === "stdio" || server.transport === "stdio") {
    return { error: "stdio" } as const;
  }
  const url = typeof server.url === "string" ? server.url.trim() : "";
  const parsed = URL.parse(url);
  if (
    !parsed ||
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    url.length > 2048
  ) {
    return { error: "invalidUrl" } as const;
  }
  const transport =
    explicitTransport(server.transport) ??
    explicitTransport(server.type) ??
    (parsed.pathname.endsWith("/sse") ? "sse" : "http");
  const { headers = {} } = server;
  if (!isObject(headers) || hasDuplicateMcpHeaders(Object.keys(headers)))
    return { error: "invalidHeaders" } as const;
  const customHeaders: Record<string, string> = {};
  let authHeaderName = "";
  let authHeaderValue = "";
  for (const [key, value] of Object.entries(headers)) {
    const header = mcpHeaderValue.safeParse(value);
    if (!header.success) return { error: "invalidHeaders" } as const;
    if (/^(authorization|x-api-key|api-key|apikey)$/i.test(key.trim())) {
      // 表单只能保存一个凭据，其他认证头不能转存到可导出的普通请求头中。
      if (authHeaderName) return { error: "multipleAuth" } as const;
      authHeaderName = key.trim();
      authHeaderValue = header.data;
    } else {
      const custom = mcpCustomHeaderName.safeParse(key);
      if (!custom.success) return { error: "invalidHeaders" } as const;
      customHeaders[custom.data] = header.data;
    }
  }
  return {
    name,
    multiple,
    url,
    transport,
    authMode: authHeaderName ? "header" : "none",
    authHeaderName,
    authHeaderValue,
    customHeaders,
  } as const;
}
