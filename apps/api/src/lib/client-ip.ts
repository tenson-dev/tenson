import { BlockList, isIP } from "node:net";

export const DEFAULT_TRUSTED_PROXIES = ["127.0.0.0/8", "::1/128"] as const;

interface ParsedCidr {
  address: string;
  type: "ipv4" | "ipv6";
  prefix?: number;
}

interface TrustedProxyMatcher {
  blockList: BlockList;
  hasEntries: boolean;
}

const TRUSTED_PROXY_MATCHER_CACHE_LIMIT = 32;
const trustedProxyMatcherCache = new Map<string, TrustedProxyMatcher>();

function canonicalizeIpv6(address: string): string {
  const parsed = URL.parse(`http://[${address}]`);
  const hostname = parsed?.hostname;
  if (hostname && hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1);
  }
  return address;
}

export function normalizeIpAddress(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const zoneIndex = trimmed.indexOf("%");
  if (zoneIndex > 0) {
    // Strip any RFC 4007 IPv6 zone identifier accepted by Node's net.isIP (e.g. `fe80::1%eth0`
    // or `fe80::1%eth0:1`) and canonicalize to RFC 5952 IPv6 (matching PostgreSQL `inet`).
    // Reject invalid or IPv4 zoned values instead of forwarding raw `%` suffixes.
    if (isIP(trimmed) === 6) {
      return canonicalizeIpv6(trimmed.slice(0, zoneIndex));
    }
    return "";
  }
  if (trimmed.startsWith("::ffff:")) {
    const mapped = trimmed.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  if (isIP(trimmed) === 6) {
    return canonicalizeIpv6(trimmed);
  }
  return trimmed;
}

function normalizeIp(raw: string): string {
  return normalizeIpAddress(raw);
}

export function parseTrustedProxyCidr(entry: string): ParsedCidr | null {
  const trimmed = entry.trim();
  if (!trimmed) return null;

  const slashIndex = trimmed.lastIndexOf("/");
  const rawIp = slashIndex === -1 ? trimmed : trimmed.slice(0, slashIndex);
  const address = normalizeIp(rawIp);
  const family = isIP(address);
  if (family === 0) return null;

  const type: "ipv4" | "ipv6" = family === 4 ? "ipv4" : "ipv6";
  if (slashIndex === -1) {
    return { address, type };
  }

  const prefixPart = trimmed.slice(slashIndex + 1);
  if (!/^\d+$/.test(prefixPart)) return null;
  const prefix = Number(prefixPart);
  const maxBits = family === 4 ? 32 : 128;
  if (prefix < 0 || prefix > maxBits) return null;
  return { address, type, prefix };
}

export function findInvalidTrustedProxyCidrs(entries: readonly string[]): string[] {
  return entries.filter((entry) => parseTrustedProxyCidr(entry) === null);
}

function getTrustedProxyMatcher(trustedProxies: readonly string[]): TrustedProxyMatcher {
  const cacheKey = trustedProxies.join("\0");
  const cached = trustedProxyMatcherCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const blockList = new BlockList();
  let hasEntries = false;
  for (const entry of trustedProxies) {
    const parsed = parseTrustedProxyCidr(entry);
    if (!parsed) continue;
    if (parsed.prefix === undefined) {
      blockList.addAddress(parsed.address, parsed.type);
    } else {
      blockList.addSubnet(parsed.address, parsed.prefix, parsed.type);
    }
    hasEntries = true;
  }

  const matcher: TrustedProxyMatcher = { blockList, hasEntries };
  if (trustedProxyMatcherCache.size >= TRUSTED_PROXY_MATCHER_CACHE_LIMIT) {
    const oldestKey = trustedProxyMatcherCache.keys().next().value;
    if (oldestKey !== undefined) {
      trustedProxyMatcherCache.delete(oldestKey);
    }
  }
  trustedProxyMatcherCache.set(cacheKey, matcher);
  return matcher;
}

function isIpValid(rawIp: string): boolean {
  return isIP(normalizeIp(rawIp)) !== 0;
}

function isTrustedProxyIp(rawIp: string, matcher: TrustedProxyMatcher): boolean {
  const ip = normalizeIp(rawIp);
  const family = isIP(ip);
  if (family === 0) return false;
  return matcher.blockList.check(ip, family === 4 ? "ipv4" : "ipv6");
}

function resolveFromForwardedHeader(
  headerValue: string,
  matcher: TrustedProxyMatcher,
): string | null {
  const hops = headerValue
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (hops.length === 0) return null;

  if (matcher.hasEntries) {
    // Walk from the nearest proxy to the first untrusted hop. A malformed hop ends the trusted chain.
    for (let i = hops.length - 1; i >= 0; i--) {
      const candidate = hops[i]!;
      if (!isIpValid(candidate)) return null;
      if (isTrustedProxyIp(candidate, matcher)) {
        continue;
      }
      return normalizeIp(candidate);
    }
    // All hops were trusted proxies: return null so caller can fall back to x-real-ip.
    return null;
  }

  if (hops.length !== 1) return null;
  const single = hops[0]!;
  return isIpValid(single) ? normalizeIp(single) : null;
}

export function extractClientIp(
  headers: Headers | undefined | null,
  trustedProxies: readonly string[] = DEFAULT_TRUSTED_PROXIES,
  remoteAddress?: string | null,
): string | null {
  const matcher = getTrustedProxyMatcher(trustedProxies);
  const normalizedRemote =
    remoteAddress && isIpValid(remoteAddress) ? normalizeIp(remoteAddress) : null;

  // When the direct TCP peer is known and is NOT a trusted proxy, ignore forwarded headers
  // so direct callers cannot spoof client IPs for rate limiting or Audit Logs.
  if (normalizedRemote && (!matcher.hasEntries || !isTrustedProxyIp(normalizedRemote, matcher))) {
    return normalizedRemote;
  }

  if (headers) {
    for (const headerName of ["x-forwarded-for", "x-real-ip"] as const) {
      const value = headers.get(headerName);
      if (!value) continue;
      const resolved = resolveFromForwardedHeader(value, matcher);
      if (resolved) {
        return resolved;
      }
    }
  }

  return normalizedRemote;
}
