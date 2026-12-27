import { redirect } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import {
  getRequestHeader,
  getResponseHeaders,
  setResponseHeader,
  setResponseStatus,
} from "@tanstack/react-start/server";
import { type ApiComponents, createApiClient } from "@tenson/api-client";
import {
  DATA_SCOPE_VALUES,
  errorResponseSchema,
  hasPermissions,
  type PermissionCheckMode,
  type PermissionCode,
} from "@tenson/shared";
import { isLocale, isTimeZone, readTimeZoneCookie, SUPPORTED_LOCALES } from "@tenson/shared/i18n";
import {
  type PublicSettings,
  publicSettingsDefaults,
  publicSettingsSchema,
} from "@tenson/shared/settings";
import { z } from "zod";

import { getBrowserApiHeaders } from "../../i18n/browser-regional-preferences";
import { readPreferenceCookies } from "../../i18n/preferences";
import { ApiHttpError } from "../api/api-error";
import { sanitizeRedirectTarget } from "./redirect";
import { sessionResponseMiddleware } from "./session-sync";

export type AuthzMe = ApiComponents["schemas"]["AuthzMeResponse"];
export type AdminBootstrap = ApiComponents["schemas"]["MeResponse"];
export type DashboardSession = Omit<AdminBootstrap, "authz">;
type AuthConfig = ApiComponents["schemas"]["AuthConfigResponse"];

const passwordRestrictionSchema = z.object({
  messageKey: z.literal("errors.passwordChangeRequired"),
  messageParams: z.object({ action: z.enum(["changePassword", "stopImpersonation"]) }),
});

const mfaRestrictionSchema = z.object({
  messageKey: z.literal("errors.mfaSetupRequired"),
  messageParams: z.object({ action: z.enum(["setupMfa", "stopImpersonation"]) }),
});

type AuthRequestResult<T> =
  | { status: "ok"; data: T }
  | { status: "unauthenticated" }
  | ({ status: "password-change-required" } & z.output<
      typeof passwordRestrictionSchema
    >["messageParams"])
  | ({ status: "mfa-setup-required" } & z.output<typeof mfaRestrictionSchema>["messageParams"])
  | { status: "error"; statusCode: number; requestId: string | null };

type BootstrapResult = AuthRequestResult<AdminBootstrap>;
type AuthzRefreshResult = AuthRequestResult<AuthzMe>;

type ProtectedRouteDecision =
  | { allowed: true; session: DashboardSession; authz: AuthzMe }
  | {
      allowed: false;
      redirectTo: "/login" | "/change-password" | "/mfa-setup";
      search: { redirect?: string };
    };

export type PermissionGuardDecision = { allowed: true } | { allowed: false; redirectTo: "/403" };

interface SsrRequestContext {
  baseUrl: string;
  readHeader: (name: string) => string | undefined;
  readResponseCookies: () => string[];
  setResponseCookies: (cookies: string[]) => void;
}

interface AuthBootstrapAdapters {
  fetch?: typeof fetch;
  baseUrl?: string;
  getHeaders?: () => HeadersInit;
  getSsrContext?: () => SsrRequestContext | undefined;
}

const SSR_FETCH_TIMEOUT_MS = 5000;
const setBootstrapHttpStatus = createIsomorphicFn().server(setResponseStatus);

const DEFAULT_AUTH_CONFIG: AuthConfig = {
  mailConfigured: false,
  captcha: { provider: "none", siteKey: null },
};

const authzSchema = z.object({
  userId: z.string().min(1),
  deptId: z.number().int().nullable(),
  deptPath: z.string().nullable(),
  deptName: z.string().nullable(),
  isSuperAdmin: z.boolean(),
  roleCodes: z.array(z.string()),
  permissions: z.array(z.string()),
  dataScopes: z.array(
    z.object({
      roleId: z.number().int(),
      roleCode: z.string(),
      dataScope: z.enum(DATA_SCOPE_VALUES),
      customDeptIds: z.array(z.number().int()),
    }),
  ),
}) satisfies z.ZodType<AuthzMe>;

const bootstrapSchema = z
  .object({
    userId: z.string().min(1),
    sessionId: z.string().min(1),
    username: z.string(),
    name: z.string(),
    email: z.string(),
    deptId: z.number().int().nullable(),
    impersonatedBy: z.string().nullable(),
    authz: authzSchema,
    departmentName: z.string().nullable(),
    roleNames: z.array(z.string()),
    phoneMasked: z.string().nullable(),
    hasPhone: z.boolean(),
    locale: z.enum(SUPPORTED_LOCALES).nullable(),
    timezone: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .refine(({ userId, authz }) => authz.userId === userId) satisfies z.ZodType<AdminBootstrap>;

const authConfigSchema = z.object({
  mailConfigured: z.boolean(),
  captcha: z.object({
    provider: z.enum(["none", "cloudflare-turnstile", "altcha"]),
    siteKey: z.string().nullable(),
  }),
}) satisfies z.ZodType<AuthConfig>;

function buildForwardedHeaders(
  readHeader: SsrRequestContext["readHeader"],
  cookie: string | undefined,
): Headers {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);

  const { localeCookie, timezoneCookie } = readPreferenceCookies(cookie);
  const browserLanguage = readHeader("accept-language");
  const explicitTimezone = readHeader("x-timezone");
  const cookieTimezone = readTimeZoneCookie(timezoneCookie);
  // Forward device observations as Cookie values so a saved fixed Time Zone can take priority.
  const timezone = isTimeZone(explicitTimezone)
    ? explicitTimezone
    : cookieTimezone?.followsBrowser
      ? undefined
      : cookieTimezone?.timezone;
  if (isLocale(localeCookie)) headers.set("accept-language", localeCookie);
  // Separate the browser's negotiation from an explicit Locale so the API can prefer the User's saved Locale.
  if (browserLanguage) headers.set("x-browser-accept-language", browserLanguage);
  if (timezone) headers.set("x-timezone", timezone);

  for (const name of ["x-forwarded-for", "x-real-ip", "user-agent", "x-request-id"]) {
    const value = readHeader(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

type RequiredAction = Extract<
  BootstrapResult,
  { status: "password-change-required" | "mfa-setup-required" }
>;

export function requireAuthAction(
  bootstrap: BootstrapResult,
  status: RequiredAction["status"],
  search: { redirect?: string },
): asserts bootstrap is RequiredAction {
  if (bootstrap.status === status) return;
  if (bootstrap.status === "ok") redirect({ throw: true, href: search.redirect ?? "/" });
  if (bootstrap.status === "password-change-required")
    redirect({ throw: true, to: "/change-password", search });
  if (bootstrap.status === "mfa-setup-required")
    redirect({ throw: true, to: "/mfa-setup", search });
  redirect({ throw: true, to: "/login", search });
}

export function rejectFailedBootstrap(bootstrap: BootstrapResult) {
  if (bootstrap.status === "error") {
    setBootstrapHttpStatus(bootstrap.statusCode);
    throw new ApiHttpError(bootstrap.statusCode, bootstrap.requestId);
  }
}

export function evaluateProtectedRoute(
  bootstrap: BootstrapResult,
  locationHref: string,
): ProtectedRouteDecision {
  if (bootstrap.status === "error") {
    throw new ApiHttpError(bootstrap.statusCode, bootstrap.requestId);
  }
  if (
    bootstrap.status === "unauthenticated" ||
    bootstrap.status === "password-change-required" ||
    bootstrap.status === "mfa-setup-required"
  ) {
    const target = sanitizeRedirectTarget(locationHref, "/");
    return {
      allowed: false,
      redirectTo:
        bootstrap.status === "password-change-required"
          ? "/change-password"
          : bootstrap.status === "mfa-setup-required"
            ? "/mfa-setup"
            : "/login",
      search: target === "/" ? {} : { redirect: target },
    };
  }

  const { authz, ...session } = bootstrap.data;
  return { allowed: true, session, authz };
}

export function evaluatePermissionGuard(
  authz: Pick<AuthzMe, "permissions" | "isSuperAdmin"> | null | undefined,
  required: PermissionCode | readonly PermissionCode[],
  mode: PermissionCheckMode = "ALL",
): PermissionGuardDecision {
  if (!authz || !hasPermissions(authz.permissions, authz.isSuperAdmin, required, mode)) {
    return { allowed: false, redirectTo: "/403" };
  }
  return { allowed: true };
}

export function createAdminAuthBootstrap(adapters: AuthBootstrapAdapters) {
  async function request<T>(
    path: "/api/me" | "/api/authz/me" | "/api/auth-config" | "/api/public/settings",
    schema: z.ZodType<T>,
    requiresSession: boolean,
  ): Promise<AuthRequestResult<T>> {
    const ssr = adapters.getSsrContext?.();
    const cookie = ssr?.readHeader("cookie");
    if (ssr && !cookie && requiresSession) return { status: "unauthenticated" };

    const client = createApiClient({
      baseUrl: ssr?.baseUrl ?? adapters.baseUrl,
      fetch: adapters.fetch,
      getHeaders: ssr ? () => buildForwardedHeaders(ssr.readHeader, cookie) : adapters.getHeaders,
    }).fetchClient;

    if (ssr) {
      client.use({
        onResponse({ response }) {
          const cookies = response.headers.getSetCookie();
          if (cookies.length > 0) {
            // The SSR request can claim the daily renewal before the browser calls the API.
            ssr.setResponseCookies([...ssr.readResponseCookies(), ...cookies]);
          }
        },
      });
    } else if (requiresSession) {
      client.use(sessionResponseMiddleware);
    }

    let response: Response;
    let payload: string | undefined;
    let failure: unknown;
    try {
      const isPublicSettings = path === "/api/public/settings";
      ({
        response,
        data: payload,
        error: failure,
      } = await client.GET(path, {
        parseAs: "text",
        signal: ssr || isPublicSettings ? AbortSignal.timeout(SSR_FETCH_TIMEOUT_MS) : undefined,
        cache: isPublicSettings ? "no-store" : undefined,
      }));
    } catch {
      return {
        status: "error",
        statusCode: 503,
        requestId: ssr?.readHeader("x-request-id") ?? null,
      };
    }

    if (response.status === 403) {
      const restriction = passwordRestrictionSchema.safeParse(failure);
      if (restriction.success) {
        return {
          status: "password-change-required",
          action: restriction.data.messageParams.action,
        };
      }
      const mfaRestriction = mfaRestrictionSchema.safeParse(failure);
      if (mfaRestriction.success) {
        return {
          status: "mfa-setup-required",
          action: mfaRestriction.data.messageParams.action,
        };
      }
    }
    if (response.status === 401) return { status: "unauthenticated" };
    if (!response.ok) {
      const parsed = errorResponseSchema.safeParse(failure);
      return {
        status: "error",
        statusCode: response.status,
        requestId: parsed.data?.requestId ?? response.headers.get("x-request-id"),
      };
    }

    const malformed = {
      status: "error",
      statusCode: 502,
      requestId: response.headers.get("x-request-id"),
    } as const;
    try {
      const value: unknown = JSON.parse(payload ?? "");
      const parsed = schema.safeParse(value);
      if (parsed.success) return { status: "ok", data: parsed.data };
    } catch {
      return malformed;
    }
    return malformed;
  }

  return {
    getBootstrap: (): Promise<BootstrapResult> => request("/api/me", bootstrapSchema, true),
    refreshAuthz: (): Promise<AuthzRefreshResult> => request("/api/authz/me", authzSchema, true),
    async getAuthConfig(): Promise<AuthConfig> {
      const config = await request("/api/auth-config", authConfigSchema, false);
      return config.status === "ok" ? config.data : DEFAULT_AUTH_CONFIG;
    },
    async getPublicSettings(): Promise<PublicSettings> {
      const settings = await request("/api/public/settings", publicSettingsSchema, false);
      return settings.status === "ok" ? settings.data : publicSettingsDefaults;
    },
  };
}

function resolveInternalApiBaseUrl(): string {
  const configured = process.env.API_INTERNAL_URL ?? process.env.API_PROXY_TARGET;
  if (configured && configured.trim().length > 0) {
    return configured.replace(/\/$/, "");
  }
  return `http://127.0.0.1:${process.env.API_PORT ?? "3001"}`;
}

const getSsrContext = createIsomorphicFn()
  .server((): SsrRequestContext => ({
    baseUrl: resolveInternalApiBaseUrl(),
    readHeader: getRequestHeader,
    readResponseCookies: () => getResponseHeaders().getSetCookie(),
    setResponseCookies: (cookies) => setResponseHeader("set-cookie", cookies),
  }))
  .client(() => undefined);

export const adminAuth = createAdminAuthBootstrap({
  getSsrContext,
  getHeaders: getBrowserApiHeaders,
});
