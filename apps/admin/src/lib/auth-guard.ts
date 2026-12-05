import type { ApiComponents } from "@workspace/api-client";

import { sanitizeRedirectTarget } from "./redirect";

export type CurrentSession = ApiComponents["schemas"]["CurrentSessionResponse"];

export type ProtectedRouteDecision =
  | {
      allowed: true;
      session: CurrentSession;
    }
  | {
      allowed: false;
      redirectTo: "/login";
      search: {
        redirect?: string;
      };
    };

export function buildLoginRedirectSearch(locationHref: string): { redirect?: string } {
  const safe = sanitizeRedirectTarget(locationHref, "/");
  return safe === "/" ? {} : { redirect: safe };
}

export function evaluateProtectedRoute(
  session: CurrentSession | null,
  locationHref: string,
): ProtectedRouteDecision {
  if (!session) {
    return {
      allowed: false,
      redirectTo: "/login",
      search: buildLoginRedirectSearch(locationHref),
    };
  }

  return {
    allowed: true,
    session,
  };
}
