import { createMiddleware } from "hono/factory";

import { DomainError } from "../lib/errors";
import type { AppBindings } from "../lib/openapi";

export function createTrustedOriginMiddleware(trustedOrigins: readonly string[]) {
  const allowed = new Set(trustedOrigins.map((url) => new URL(url).origin));

  return createMiddleware<AppBindings>(async (c, next) => {
    const origin = c.req.header("origin");
    const fetchSite = c.req.header("sec-fetch-site");
    // A configured Origin takes precedence. Without it, allow same-origin browser requests and
    // clients without Fetch Metadata, including CLI calls that do not send either header.
    const trusted =
      origin !== undefined
        ? allowed.has(origin)
        : fetchSite === undefined || fetchSite === "same-origin" || fetchSite === "none";

    if (!trusted) {
      throw DomainError.forbidden("errors.untrustedOrigin");
    }
    await next();
  });
}
