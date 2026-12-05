import { isIP } from "node:net";

export const DEFAULT_TRUSTED_PROXIES = ["127.0.0.0/8", "::1/128"] as const;

interface ParsedCidr {
  bytes: Uint8Array;
  prefix: number;
}

function normalizeIp(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith("::ffff:")) {
    const mapped = trimmed.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  return trimmed;
}

function replaceDottedIpv4Tail(ipv6: string): string {
  const tailStart = ipv6.lastIndexOf(":") + 1;
  const tail = ipv6.slice(tailStart);
  if (isIP(tail) !== 4) return ipv6;
  const octets = tail.split(".").map(Number);
  const high = (((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16);
  const low = (((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16);
  return `${ipv6.slice(0, tailStart)}${high}:${low}`;
}

function expandIpv6Groups(ipv6: string): string[] | null {
  const normalized = replaceDottedIpv4Tail(ipv6.toLowerCase());
  const parts = normalized.split("::");
  if (parts.length > 2) return null;

  if (parts.length === 2) {
    const left = parts[0] ? parts[0].split(":") : [];
    const right = parts[1] ? parts[1].split(":") : [];
    const missing = 8 - left.length - right.length;
    if (missing < 0) return null;
    return [
      ...left.map((g) => g.padStart(4, "0")),
      ...Array<string>(missing).fill("0000"),
      ...right.map((g) => g.padStart(4, "0")),
    ];
  }

  const groups = normalized.split(":");
  if (groups.length !== 8) return null;
  return groups.map((g) => g.padStart(4, "0"));
}

function ipToBytes(rawIp: string): Uint8Array | null {
  const ip = normalizeIp(rawIp);
  const family = isIP(ip);
  if (family === 4) {
    return Uint8Array.from(ip.split(".").map((octet) => Number(octet)));
  }
  if (family === 6) {
    const groups = expandIpv6Groups(ip);
    if (!groups) return null;

    // Convert IPv4-mapped IPv6 (0000:0000:0000:0000:0000:ffff:xxxx:xxxx) to 4-byte IPv4
    if (
      groups[0] === "0000" &&
      groups[1] === "0000" &&
      groups[2] === "0000" &&
      groups[3] === "0000" &&
      groups[4] === "0000" &&
      groups[5] === "ffff"
    ) {
      const high = Number.parseInt(groups[6]!, 16);
      const low = Number.parseInt(groups[7]!, 16);
      return Uint8Array.from([(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff]);
    }

    const bytes = new Uint8Array(16);
    for (let i = 0; i < 8; i++) {
      const group = Number.parseInt(groups[i]!, 16);
      bytes[i * 2] = (group >> 8) & 0xff;
      bytes[i * 2 + 1] = group & 0xff;
    }
    return bytes;
  }
  return null;
}

export function parseTrustedProxyCidr(entry: string): ParsedCidr | null {
  const trimmed = entry.trim();
  if (!trimmed) return null;
  const slashIndex = trimmed.lastIndexOf("/");
  const ipPart = slashIndex === -1 ? trimmed : trimmed.slice(0, slashIndex);
  const bytes = ipToBytes(ipPart);
  if (!bytes) return null;

  const maxBits = bytes.length * 8;
  if (slashIndex === -1) {
    return { bytes, prefix: maxBits };
  }

  const prefixPart = trimmed.slice(slashIndex + 1);
  if (!/^\d+$/.test(prefixPart)) return null;
  const prefix = Number(prefixPart);
  if (prefix < 0 || prefix > maxBits) return null;
  return { bytes, prefix };
}

export function findInvalidTrustedProxyCidrs(entries: readonly string[]): string[] {
  return entries.filter((entry) => parseTrustedProxyCidr(entry) === null);
}

function matchesCidr(ipBytes: Uint8Array, net: ParsedCidr): boolean {
  if (ipBytes.length !== net.bytes.length) return false;
  let remaining = net.prefix;
  for (let i = 0; i < ipBytes.length && remaining > 0; i++) {
    const bits = remaining >= 8 ? 8 : remaining;
    const mask = bits === 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
    if ((ipBytes[i]! & mask) !== (net.bytes[i]! & mask)) {
      return false;
    }
    remaining -= bits;
  }
  return true;
}

function resolveFromForwardedHeader(
  headerValue: string,
  parsedTrustedProxies: readonly ParsedCidr[],
): string | null {
  const hops = headerValue
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (hops.length === 0) return null;

  if (parsedTrustedProxies.length > 0) {
    // Walk right-to-left and fail closed on the first malformed hop (matches Better Auth getIPFromHeader).
    for (let i = hops.length - 1; i >= 0; i--) {
      const candidate = hops[i]!;
      const bytes = ipToBytes(candidate);
      if (!bytes) return null;
      if (parsedTrustedProxies.some((net) => matchesCidr(bytes, net))) {
        continue;
      }
      return normalizeIp(candidate);
    }
    // All hops were trusted proxies: return null so caller can fall back to x-real-ip.
    return null;
  }

  if (hops.length !== 1) return null;
  const single = hops[0]!;
  return ipToBytes(single) ? normalizeIp(single) : null;
}

export function extractClientIp(
  headers: Headers | undefined | null,
  trustedProxies: readonly string[] = DEFAULT_TRUSTED_PROXIES,
): string | null {
  if (!headers) return null;

  const parsedProxies = trustedProxies
    .map(parseTrustedProxyCidr)
    .filter((cidr): cidr is ParsedCidr => cidr !== null);

  for (const headerName of ["x-forwarded-for", "x-real-ip"] as const) {
    const value = headers.get(headerName);
    if (!value) continue;
    const resolved = resolveFromForwardedHeader(value, parsedProxies);
    if (resolved) {
      return resolved;
    }
  }

  return null;
}
