import { cors } from "hono/cors";
import { createMiddleware } from "hono/factory";

import { DomainError } from "../lib/errors";
import type { AppBindings } from "../lib/openapi";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function createApiCorsMiddleware(
  appUrl: string,
  allowedOrigins: readonly string[],
  trustedOrigins: readonly string[] = [],
) {
  const appOrigin = new URL(appUrl).origin;
  const allowed = new Set(allowedOrigins);
  const trusted = new Set(trustedOrigins.map((url) => new URL(url).origin));
  return cors({
    origin(origin, c) {
      if (!origin || origin === appOrigin) return null;
      if (!allowed.has(origin)) throw DomainError.forbidden("errors.untrustedOrigin");
      // CORS alone never grants a client access to a User's Cookie Session.
      if (trusted.has(origin)) c.header("Access-Control-Allow-Credentials", "true");
      return origin;
    },
  });
}

export function createTrustedOriginMiddleware(trustedOrigins: readonly string[]) {
  const allowed = new Set(trustedOrigins.map((url) => new URL(url).origin));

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
