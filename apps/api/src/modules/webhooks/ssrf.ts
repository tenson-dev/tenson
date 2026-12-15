import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

import { DomainError } from "../../lib/errors";

export interface WebhookUrlValidationOptions {
  readonly allowPrivateTargets?: boolean;
  readonly lookup?: (hostname: string) => Promise<ReadonlyArray<{ address: string }>>;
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

export interface ValidatedWebhookTarget {
  readonly url: URL;
  readonly address: string;
  readonly family: 4 | 6;
}

/**
 * Validates that a Webhook destination URL uses HTTP(S) without embedded credentials and
 * resolves exclusively to non-blocked IP addresses, returning the pinned address for socket dial.
 */
export async function resolveSafeWebhookTarget(
  rawUrl: string,
  options?: WebhookUrlValidationOptions,
): Promise<ValidatedWebhookTarget> {
  const parsed = URL.parse(rawUrl.trim());
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw DomainError.badRequest("errors.webhookUrlInvalid");
  }

  const bareHost = parsed.hostname.replace(/^\[|\]$/g, "");
  const ipVersion = isIP(bareHost);

  if (options?.allowPrivateTargets) {
    if (ipVersion === 4 || ipVersion === 6) {
      return { url: parsed, address: bareHost, family: ipVersion };
    }
    let resolved: ReadonlyArray<{ address: string }>;
    try {
      resolved = options.lookup
        ? await options.lookup(bareHost)
        : await dnsLookup(bareHost, { all: true });
    } catch {
      throw DomainError.badRequest("errors.webhookUrlBlocked");
    }
    const first = resolved[0]?.address;
    const firstFamily = first ? isIP(first) : 0;
    if (!first || (firstFamily !== 4 && firstFamily !== 6)) {
      throw DomainError.badRequest("errors.webhookUrlBlocked");
    }
    return { url: parsed, address: first, family: firstFamily };
  }

  if (isBlockedHostname(bareHost)) {
    throw DomainError.badRequest("errors.webhookUrlBlocked");
  }

  if (ipVersion === 4 || ipVersion === 6) {
    if (isBlockedIpAddress(bareHost)) {
      throw DomainError.badRequest("errors.webhookUrlBlocked");
    }
    return { url: parsed, address: bareHost, family: ipVersion };
  }

  let resolved: ReadonlyArray<{ address: string }>;
  try {
    resolved = options?.lookup
      ? await options.lookup(bareHost)
      : await dnsLookup(bareHost, { all: true });
  } catch {
    throw DomainError.badRequest("errors.webhookUrlBlocked");
  }

  if (resolved.length === 0 || resolved.some(({ address }) => isBlockedIpAddress(address))) {
    throw DomainError.badRequest("errors.webhookUrlBlocked");
  }
  const pinned = resolved[0]!.address;
  const pinnedFamily = isIP(pinned);
  if (pinnedFamily !== 4 && pinnedFamily !== 6) {
    throw DomainError.badRequest("errors.webhookUrlBlocked");
  }
  return { url: parsed, address: pinned, family: pinnedFamily };
}

export async function assertSafeWebhookUrl(
  rawUrl: string,
  options?: WebhookUrlValidationOptions,
): Promise<URL> {
  const target = await resolveSafeWebhookTarget(rawUrl, options);
  return target.url;
}
