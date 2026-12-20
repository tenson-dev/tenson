import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

import { DomainError, type ErrorMessageKey } from "./errors";

export interface SsrfValidationOptions {
  readonly allowPrivateTargets?: boolean;
  /**
   * Explicitly allowlisted hostnames or `host:port` entries (e.g. `mcp.internal`, `127.0.0.1:43123`,
   * `[::1]:8080`). Even for allowlisted hosts, `http:` / `https:` scheme and no embedded credentials
   * are ALWAYS enforced.
   */
  readonly allowedHosts?: readonly string[];
  readonly lookup?: (hostname: string) => Promise<ReadonlyArray<{ address: string }>>;
  readonly invalidUrlErrorKey?: ErrorMessageKey;
  readonly blockedUrlErrorKey?: ErrorMessageKey;
}

export interface ValidatedNetworkTarget {
  readonly url: URL;
  readonly address: string;
  readonly family: 4 | 6;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((segment) => Number(segment));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved
  return false;
}

function parseIpv6ToHexGroups(raw: string): number[] | null {
  const withoutZone = raw.split("%")[0]!.toLowerCase();
  const mappedIpv4Match = /^(.*):(\d+\.\d+\.\d+\.\d+)$/.exec(withoutZone);
  let normalized = withoutZone;
  if (mappedIpv4Match) {
    const octets = mappedIpv4Match[2]!.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${mappedIpv4Match[1]!}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;

  const full = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  const groups = full.map((g) => Number.parseInt(g, 16));
  return groups.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff) ? null : groups;
}

export function isBlockedIpAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isBlockedIpv4(address);
  if (version !== 6) return true;

  const groups = parseIpv6ToHexGroups(address);
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // :: (unspecified) and ::1 (loopback)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 <= 1) {
    return true;
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    const ipv4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
    return isBlockedIpv4(ipv4);
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 documentation
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  return (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  );
}

function parseAllowlistHostEntry(raw: string): { host: string; port: string | null } | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.includes("/") || trimmed.includes("@") || trimmed.includes("?")) {
    return null;
  }
  const probe = URL.parse(`http://${trimmed}`);
  if (!probe || !probe.hostname || probe.username !== "" || probe.password !== "") {
    return null;
  }
  const host = probe.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return null;
  const hasExplicitPort = trimmed.startsWith("[")
    ? trimmed.includes("]:")
    : trimmed.includes(":") && isIP(trimmed) === 0;
  if (hasExplicitPort && !probe.port) {
    // Handles explicit default port ":80" normalized away by URL.parse
    const portPart = trimmed.slice(trimmed.lastIndexOf(":") + 1);
    return /^\d{1,5}$/.test(portPart) ? { host, port: portPart } : null;
  }
  return { host, port: probe.port || null };
}

export function isValidAllowedHostEntry(entry: string): boolean {
  return parseAllowlistHostEntry(entry) !== null;
}

export function isHostAllowlisted(parsed: URL, allowedHosts?: readonly string[]): boolean {
  if (!allowedHosts?.length) return false;
  const targetHost = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  const targetPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");

  for (const raw of allowedHosts) {
    const entry = parseAllowlistHostEntry(raw);
    if (!entry) continue;
    if (entry.host !== targetHost) continue;
    if (entry.port === null || entry.port === targetPort) return true;
  }
  return false;
}

/**
 * Validates that a remote target URL uses HTTP(S) without embedded credentials and resolves
 * exclusively to non-blocked IP addresses (unless explicitly allowed by `allowPrivateTargets` or
 * `allowedHosts`), returning the pinned address for socket dial.
 */
export async function resolveSafeNetworkTarget(
  rawUrl: string,
  options?: SsrfValidationOptions,
): Promise<ValidatedNetworkTarget> {
  const invalidKey = options?.invalidUrlErrorKey ?? "errors.badRequest";
  const blockedKey = options?.blockedUrlErrorKey ?? "errors.forbidden";

  const parsed = URL.parse(rawUrl.trim());
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw DomainError.badRequest(invalidKey);
  }

  const bareHost = parsed.hostname.replace(/^\[|\]$/g, "");
  const ipVersion = isIP(bareHost);
  const allowPrivate =
    options?.allowPrivateTargets === true || isHostAllowlisted(parsed, options?.allowedHosts);

  async function lookupAddresses() {
    try {
      return await (options?.lookup
        ? options.lookup(bareHost)
        : dnsLookup(bareHost, { all: true }));
    } catch (cause) {
      // Keep the same public rejection as an unsafe address. Model routing only
      // needs the DNS code, never the original message containing the hostname.
      const blocked = DomainError.badRequest(blockedKey);
      if (cause instanceof Error && "code" in cause && typeof cause.code === "string") {
        blocked.cause = { code: cause.code };
      }
      throw blocked;
    }
  }
  if (allowPrivate) {
    if (ipVersion === 4 || ipVersion === 6) {
      return { url: parsed, address: bareHost, family: ipVersion };
    }
    const resolved = await lookupAddresses();
    const first = resolved[0]?.address;
    const firstFamily = first ? isIP(first) : 0;
    if (!first || (firstFamily !== 4 && firstFamily !== 6)) {
      throw DomainError.badRequest(blockedKey);
    }
    return { url: parsed, address: first, family: firstFamily };
  }

  if (isBlockedHostname(bareHost)) {
    throw DomainError.badRequest(blockedKey);
  }

  if (ipVersion === 4 || ipVersion === 6) {
    if (isBlockedIpAddress(bareHost)) {
      throw DomainError.badRequest(blockedKey);
    }
    return { url: parsed, address: bareHost, family: ipVersion };
  }

  const resolved = await lookupAddresses();
  if (resolved.length === 0 || resolved.some(({ address }) => isBlockedIpAddress(address))) {
    throw DomainError.badRequest(blockedKey);
  }
  const pinned = resolved[0]!.address;
  const pinnedFamily = isIP(pinned);
  if (pinnedFamily !== 4 && pinnedFamily !== 6) {
    throw DomainError.badRequest(blockedKey);
  }
  return { url: parsed, address: pinned, family: pinnedFamily };
}

export async function assertSafeNetworkUrl(
  rawUrl: string,
  options?: SsrfValidationOptions,
): Promise<URL> {
  const target = await resolveSafeNetworkTarget(rawUrl, options);
  return target.url;
}

export interface SafeNetworkFetchOptions extends SsrfValidationOptions {
  /**
   * Optional pre-validated target consumed once for the matching initial request URL,
   * avoiding a second DNS lookup between URL validation and the initial socket dial.
   */
  readonly initialTarget?: ValidatedNetworkTarget;
}

async function toRequestBuffer(body: RequestInit["body"]): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  return Buffer.from(await new Response(body).arrayBuffer());
}

/**
 * Returns a `fetch`-compatible function that pins each socket dial to its SSRF-validated IP
 * address (preventing DNS rebinding / TOCTOU races while preserving `Host` and TLS SNI) and
 * rejects HTTP 3xx redirects so credentials are never forwarded or redirected to unsafe targets.
 */
export function createSafeNetworkFetch(options: SafeNetworkFetchOptions = {}): typeof fetch {
  let pendingInitial = options.initialTarget;
  const blockedKey = options.blockedUrlErrorKey ?? "errors.forbidden";

  return async (input, init) => {
    let rawUrl: string;
    let method: string;
    let headers: Headers;
    let signal: AbortSignal | undefined;
    let body: Buffer | undefined;

    if (input instanceof Request) {
      rawUrl = input.url;
      method = (init?.method ?? input.method).toUpperCase();
      headers = new Headers(input.headers);
      if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      }
      signal = init?.signal ?? input.signal;
      if (init?.body !== undefined) {
        body = await toRequestBuffer(init.body);
      } else if (method !== "GET" && method !== "HEAD" && input.body !== null) {
        body = Buffer.from(await input.arrayBuffer());
      }
    } else {
      rawUrl = input instanceof URL ? input.toString() : input;
      method = (init?.method ?? "GET").toUpperCase();
      headers = new Headers(init?.headers);
      signal = init?.signal ?? undefined;
      if (method !== "GET" && method !== "HEAD") {
        body = await toRequestBuffer(init?.body);
      }
    }

    const parsedRequestUrl = URL.parse(rawUrl.trim());
    let target: ValidatedNetworkTarget;
    if (pendingInitial && parsedRequestUrl && parsedRequestUrl.href === pendingInitial.url.href) {
      target = pendingInitial;
      pendingInitial = undefined;
    } else {
      target = await resolveSafeNetworkTarget(rawUrl, options);
    }

    if (body !== undefined && !headers.has("content-length")) {
      headers.set("content-length", String(body.byteLength));
    }

    const isHttps = target.url.protocol === "https:";
    const requestFn = isHttps ? httpsRequest : httpRequest;
    const nodeHeaders: Record<string, string> = {};
    headers.forEach((value, key) => {
      nodeHeaders[key] = value;
    });

    return new Promise<Response>((resolve, reject) => {
      const req = requestFn(
        target.url,
        {
          method,
          headers: nodeHeaders,
          signal,
          lookup: (_hostname, lookupOpts, callback) => {
            if (typeof lookupOpts === "object" && lookupOpts?.all) {
              callback(null, [{ address: target.address, family: target.family }]);
              return;
            }
            callback(null, target.address, target.family);
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.resume();
            res.destroy();
            reject(DomainError.badRequest(blockedKey));
            return;
          }

          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const entry of value) responseHeaders.append(key, entry);
            } else {
              responseHeaders.set(key, value);
            }
          }

          if (method === "HEAD" || status === 204 || status === 205 || status === 304) {
            res.resume();
            resolve(
              new Response(null, {
                status,
                statusText: res.statusMessage,
                headers: responseHeaders,
              }),
            );
            return;
          }

          resolve(
            new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
              status,
              statusText: res.statusMessage,
              headers: responseHeaders,
            }),
          );
        },
      );

      req.on("error", reject);
      if (body !== undefined) {
        req.end(body);
      } else {
        req.end();
      }
    });
  };
}
