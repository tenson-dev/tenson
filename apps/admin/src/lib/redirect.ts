const INTERNAL_DUMMY_ORIGIN = "http://tanstack-admin.internal";

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a post-login redirect target stays strictly on an internal relative path.
 * Rejects absolute URLs, protocol-relative URLs (`//evil.com`), backslash tricks (`/\evil.com`),
 * non-http schemes (`javascript:`), control characters, and loops back to `/login`.
 */
export function sanitizeRedirectTarget(raw: unknown, fallback = "/"): string {
  if (typeof raw !== "string") {
    return fallback;
  }

  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    hasControlCharacter(trimmed) ||
    trimmed.includes("\\")
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, INTERNAL_DUMMY_ORIGIN);
    if (
      parsed.origin !== INTERNAL_DUMMY_ORIGIN ||
      !parsed.pathname.startsWith("/") ||
      parsed.pathname.startsWith("//")
    ) {
      return fallback;
    }

    const normalizedPath = parsed.pathname.toLowerCase();
    if (normalizedPath === "/login" || normalizedPath.startsWith("/login/")) {
      return fallback;
    }

    const result = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    const verified = new URL(result, INTERNAL_DUMMY_ORIGIN);
    if (verified.origin !== INTERNAL_DUMMY_ORIGIN || verified.pathname.startsWith("//")) {
      return fallback;
    }

    return result;
  } catch {
    return fallback;
  }
}
