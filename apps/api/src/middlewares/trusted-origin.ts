import { cors } from "hono/cors";
import { createMiddleware } from "hono/factory";

import { DomainError } from "../lib/errors";
import type { AppBindings } from "../lib/http/openapi";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function toOriginSet(urls: readonly string[]) {
  return new Set(urls.map((url) => new URL(url).origin));
}

export function createApiCorsMiddleware(
  appUrl: string,
  allowedOrigins: readonly string[],
  trustedOrigins: readonly string[] = [],
) {
  const appOrigin = new URL(appUrl).origin;
  const trusted = toOriginSet(trustedOrigins);
  // Allowing a cross-origin client does not automatically grant it Cookie Session credentials.
  const byOrigin = new Map(
    allowedOrigins.map((origin) => [origin, cors({ origin, credentials: trusted.has(origin) })]),
  );
  return createMiddleware<AppBindings>((c, next) => {
    const origin = c.req.header("origin");
    // Hono treats every OPTIONS as a preflight. Preserve ordinary same-origin routing.
    if (origin === undefined || origin === appOrigin) {
      c.header("Vary", "Origin", { append: true });
      return next();
    }
    const handleCors = byOrigin.get(origin);
    if (!handleCors) throw DomainError.forbidden("errors.untrustedOrigin");
    return handleCors(c, next);
  });
}

export function createTrustedOriginMiddleware(trustedOrigins: readonly string[]) {
  const allowed = toOriginSet(trustedOrigins);

  return createMiddleware<AppBindings>(async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) return next();

    const origin = c.req.header("origin");
    const fetchSite = c.req.header("sec-fetch-site");
    if (origin !== undefined) {
      if (!allowed.has(origin)) throw DomainError.forbidden("errors.untrustedOrigin");
    } else if (fetchSite !== undefined && fetchSite !== "none") {
      // A sibling subdomain is same-site but does not share the Admin origin.
      if (fetchSite !== "same-origin") throw DomainError.forbidden("errors.untrustedOrigin");
    } else {
      // Older browsers may only supply Referer. CLI clients can omit all three headers.
      const referer = c.req.header("referer");
      if (referer !== undefined && !allowed.has(URL.parse(referer)?.origin ?? "")) {
        throw DomainError.forbidden("errors.untrustedOrigin");
      }
    }
    await next();
  });
}
