import { isIP } from "node:net";

export const DEFAULT_TRUSTED_PROXIES = ["127.0.0.0/8", "::1/128"] as const;

function parseIpv4(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part) || part < 0 || part > 255)) {
    return null;
  }
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function normalizeIp(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith("::ffff:")) {
    const mapped = trimmed.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  return trimmed;
}

function isTrustedProxy(ip: string, trustedProxies: readonly string[]): boolean {
  const normalized = normalizeIp(ip);
  for (const entry of trustedProxies) {
    const trimmed = entry.trim();
    if (!trimmed) continue;

    const [network, prefixRaw] = trimmed.split("/");
    if (!network) continue;

    if (!prefixRaw) {
      if (normalizeIp(network).toLowerCase() === normalized.toLowerCase()) {
        return true;
      }
      continue;
    }

    const prefix = Number(prefixRaw);
    const ipNum = parseIpv4(normalized);
    const netNum = parseIpv4(network);
    if (
      ipNum !== null &&
      netNum !== null &&
      Number.isInteger(prefix) &&
      prefix >= 0 &&
      prefix <= 32
    ) {
      const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
      if ((ipNum & mask) === (netNum & mask)) {
        return true;
      }
    } else if (network === "::1" && prefix === 128 && normalized === "::1") {
      return true;
    }
  }
  return false;
}

export function extractClientIp(
  headers: Headers | undefined | null,
  trustedProxies: readonly string[] = DEFAULT_TRUSTED_PROXIES,
): string | null {
  if (!headers) return null;

  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) {
    const hops = forwardedFor
      .split(",")
      .map((item) => normalizeIp(item))
      .filter((item) => item.length > 0 && isIP(item) !== 0);

    if (hops.length > 0) {
      for (let i = hops.length - 1; i >= 0; i--) {
        const candidate = hops[i]!;
        if (!isTrustedProxy(candidate, trustedProxies)) {
          return candidate;
        }
      }
      return hops[0] ?? null;
    }
  }

  const realIp = headers.get("x-real-ip");
  if (realIp) {
    const normalized = normalizeIp(realIp);
    if (isIP(normalized) !== 0) {
      return normalized;
    }
  }

  return null;
}
