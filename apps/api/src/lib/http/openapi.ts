import { getConnInfo } from "@hono/node-server/conninfo";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type AuthzSnapshot,
  ERROR_CODES,
  errorResponseSchema,
  formatValidationIssue,
} from "@tenson/shared";
import type { Locale, RegionalPreferences } from "@tenson/shared/i18n";
import type { Context } from "hono";
import type { $ZodIssue } from "zod/v4/core";

import type { CurrentSessionDto } from "../../modules/sessions/schema";
import { jsonLocalizedError } from "../errors";
import { DEFAULT_TRUSTED_PROXIES, extractClientIp } from "./client-ip";
import { createApiTranslator } from "./i18n";

export const apiErrorResponseSchema = z.object(errorResponseSchema.shape).openapi("ErrorResponse");

export function jsonResponse<Schema extends z.ZodType>(description: string, schema: Schema) {
  return { description, content: { "application/json": { schema } } };
}

export type ApiErrorStatus = 400 | 401 | 402 | 403 | 404 | 409 | 413 | 429 | 503;

const STANDARD_ERROR_DESCRIPTIONS: Record<ApiErrorStatus, string> = {
  400: "Validation or domain rule error",
  401: "Unauthenticated",
  402: "Quota exhausted",
  403: "Forbidden",
  404: "Resource not found",
  409: "Conflict",
  413: "Payload too large",
  429: "Rate limit exceeded",
  503: "Service unavailable",
};

type ErrorResponseEntry = ReturnType<typeof jsonResponse<typeof apiErrorResponseSchema>>;

/**
 * Generates typed OpenAPI error response entries for standard 4xx status codes so routes do not
 * duplicate `apiErrorResponseSchema` blocks across every endpoint (ADR-0002).
 */
export function errorResponses<const T extends readonly ApiErrorStatus[]>(
  ...statuses: T
): Record<T[number], ErrorResponseEntry> {
  const entries = {} as Record<T[number], ErrorResponseEntry>;
  for (const status of statuses) {
    entries[status as T[number]] = jsonResponse(
      STANDARD_ERROR_DESCRIPTIONS[status],
      apiErrorResponseSchema,
    );
  }
  return entries;
}

export function requiredJsonBody<Schema extends z.ZodType>(schema: Schema) {
  return { required: true, content: { "application/json": { schema } } } as const;
}

export interface AppBindings {
  Variables: {
    requestId: string;
    requestStartedNs?: bigint;
    clientIp?: string | null;
    auth?: CurrentSessionDto;
    apiKeyId?: string;
    authz?: AuthzSnapshot;
    preferences?: RegionalPreferences;
    defaultPreferences?: RegionalPreferences;
    renderLocalizedError?: (locale: Locale) => object;
  };
}

/**
 * Best-effort lookup of the direct TCP peer address via `@hono/node-server/conninfo`.
 * Safely returns `null` when running in-process tests via `app.request(...)` without a socket.
 */
export function tryGetRemoteAddress(c: Context<AppBindings>): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}

/**
 * Returns the once-resolved client IP stored by `app.ts`, falling back to trusted-proxy header
 * extraction only when a middleware is invoked in an isolated unit-test app.
 */
export function resolveRequestClientIp(c: Context<AppBindings>): string | null {
  const cached = c.get("clientIp");
  if (cached !== undefined) {
    return cached;
  }
  return extractClientIp(c.req.raw.headers, [...DEFAULT_TRUSTED_PROXIES], tryGetRemoteAddress(c));
}

/**
 * Resolves the canonical per-actor bucket key (`u:<userId>` when authenticated, `ip:<clientIp>`
 * otherwise). Bearer requests share the owning User's rate limits.
 */
export function resolveActorScopeKey(c: Context<AppBindings>): string {
  const userId = c.get("auth")?.userId ?? c.get("authz")?.userId;
  if (userId) {
    return `u:${userId}`;
  }
  return `ip:${resolveRequestClientIp(c) ?? "unknown"}`;
}

export function appendSetCookies(c: Context<AppBindings>, cookies: readonly string[]) {
  // Cookie attributes can contain commas, so forward each Set-Cookie value as a separate field.
  for (const cookie of cookies) {
    c.header("Set-Cookie", cookie, { append: true });
  }
}

export const OPENAPI_DOCUMENT_CONFIG = {
  openapi: "3.1.0",
  info: {
    title: "Tenson API",
    version: "0.2.0",
    description: [
      "Standalone Hono OpenAPI 3.1 contract for the **Tenson** enterprise RBAC and AI Agent platform.",
      "",
      "### Authentication",
      "- **Cookie Session**: Primary interactive authentication (`POST /api/auth/sign-in`), protected by trusted-origin checks, CSRF defenses, and optional MFA (TOTP / Passkey).",
      "- **Bearer API Key**: Non-interactive integration (`Authorization: Bearer <key>`) scoped to an explicit **Permission** subset and inheriting the owning **User** or **Service Account** **Data Scope**.",
      "",
      "### Conventions",
      "- **Authorization**: Every business endpoint enforces code-owned RBAC **Permissions** and five-level row-level **Data Scope** isolation.",
      "- **Errors & Localization**: Responses honor `Accept-Language` / `X-Timezone` and return structured `ErrorResponse` payloads with stable machine `code` and `requestId`.",
      "- **Idempotency**: Write endpoints accept an `Idempotency-Key` header to safely retry requests without duplicating side effects.",
    ].join("\n"),
  },
  tags: [
    {
      name: "Auth",
      description: [
        "Interactive authentication, password reset, MFA (TOTP, WebAuthn Passkeys, Recovery Codes), and self-service profile, preference, and **Session** management.",
        "",
        "- Sign-in sets an `HttpOnly` **Session** Cookie backed by Redis; MFA-enabled accounts complete a two-step challenge before the Session is issued.",
        "- Self-service `/api/me/*` routes operate strictly on the currently authenticated **User**.",
      ].join("\n"),
    },
    {
      name: "SSO",
      description: [
        "Enterprise Single Sign-On (OIDC / OAuth2) identity provider configuration and login callback lifecycle.",
        "",
        "Supports provider discovery, group-to-Role mapping, JIT User provisioning, and account linking.",
      ].join("\n"),
    },
    {
      name: "API Keys",
      description: [
        "Non-interactive Bearer API Key issuance, rotation, and revocation for scripts, CI pipelines, and external integrations.",
        "",
        "Each key is bound to an explicit **Permission** subset and inherits the owning **User** or **Service Account** **Data Scope**. Plaintext secrets are returned only once at creation.",
      ].join("\n"),
    },
    {
      name: "Sessions",
      description: [
        "Active **Session** lifecycle controls, including terminating an audited **Impersonation** Session and restoring the operator's original Session.",
      ].join("\n"),
    },
    {
      name: "Authz",
      description: [
        "Effective **Authorization Snapshot** inspection and **Access Diagnosis**.",
        "",
        "Explains which **Roles**, **Permissions**, and **Data Scope** rules grant or deny access for a target **User**.",
      ].join("\n"),
    },
    {
      name: "Users",
      description: [
        "**User** and **Service Account** directory management, bulk Excel import/export, status bans, credential/MFA resets, audited phone reveal, and **Impersonation**.",
        "",
        "- Every read and write is constrained by the caller's five-level **Data Scope** and **Department** subtree.",
        "- Disabling a User, resetting credentials/MFA, or changing Roles/Departments immediately invalidates active Sessions or refreshes the **Authorization Snapshot**.",
      ].join("\n"),
    },
    {
      name: "Departments",
      description: [
        "Hierarchical **Department** tree management powered by PostgreSQL `ltree` materialized paths.",
        "",
        "Supports creating, updating, reparenting, and deleting Departments while preserving **Data Scope** subtree integrity.",
      ].join("\n"),
    },
    {
      name: "Roles",
      description: [
        "RBAC **Role** definitions, code-owned **Permission** catalog queries, and five-level **Data Scope** assignments.",
        "",
        "Updating a Role immediately invalidates cached **Authorization Snapshots** for all assigned Users.",
      ].join("\n"),
    },
    {
      name: "Dashboard",
      description: [
        "Permission- and **Data Scope**-aware operational overview metrics for the Admin Console home dashboard.",
      ].join("\n"),
    },
    {
      name: "Notices",
      description: [
        "System announcements and targeted **Notices** with draft/publish/revoke lifecycle, real-time SSE delivery, and per-User read-receipt tracking.",
      ].join("\n"),
    },
    {
      name: "Events",
      description: [
        "Server-Sent Events (SSE) stream pushing real-time **Session** revocations, new **Notices**, **Export Job** updates, and **Agent Run** notifications to connected clients.",
      ].join("\n"),
    },
    {
      name: "Files",
      description: [
        "S3-compatible **Standalone File** upload, presigned download/preview URLs, metadata listing, and cleanup.",
        "",
        "Access is enforced through **Permission** checks, **Data Scope**, and business-record attachment ownership.",
      ].join("\n"),
    },
    {
      name: "Exports",
      description: [
        "Asynchronous Excel **Export Job** status tracking and short-lived presigned download URL issuance for exports initiated by the current **User**.",
      ].join("\n"),
    },
    {
      name: "Configs",
      description: [
        "Typed runtime configuration entries (key-value parameters) with Redis caching and audit logging.",
      ].join("\n"),
    },
    {
      name: "System Settings",
      description: [
        "Grouped platform settings (authentication policy, password/MFA rules, branding, and regional defaults) with partial group updates and reset-to-default controls.",
      ].join("\n"),
    },
    {
      name: "Dictionaries",
      description: [
        "Structured lookup **Dictionary** types and items cached in Redis for dropdowns, status badges, and localized labels.",
      ].join("\n"),
    },
    {
      name: "Webhooks",
      description: [
        "Outbound **Webhook** endpoint subscriptions, HMAC secret rotation, connectivity testing, delivery logs, and single/batch failure replay.",
      ].join("\n"),
    },
    {
      name: "Logs",
      description: [
        "Immutable **Audit Log** and **Login Log** search and export with actor, **Impersonation**, action, IP, status, and date-range filters.",
      ].join("\n"),
    },
    {
      name: "Monitor",
      description: [
        "Operational observability and runtime maintenance: online **Sessions**, Redis cache inspection, BullMQ queue controls, scheduled **Jobs**, server metrics, and storage/dependency diagnostics.",
      ].join("\n"),
    },
    {
      name: "Agents",
      description: [
        "Enterprise AI **Agent** runtime and governance: multi-turn chat streaming, conversation attachments, **Agent Definitions**, **Agent Skills**, **Knowledge Bases**, **MCP** tool sources, model connections, HITL write approvals, **Agent Runs** evidence, evaluations, sandbox status, and AI observability.",
        "",
        "All tool executions inherit the calling **User**'s **Permissions** and **Data Scope**, with sensitive writes gated by human-in-the-loop approval.",
      ].join("\n"),
    },
    {
      name: "Agent Automations",
      description: [
        "Scheduled and event-driven **Agent** automations with cron/trigger management, execution history, dry-run triggers, and run cancellation.",
      ].join("\n"),
    },
    {
      name: "Metering",
      description: [
        "AI token and request **Metering**: quota policies by **Department**, **Role**, or **User**, daily usage aggregation, and enforcement mode (`observe` / `enforce`) controls.",
      ].join("\n"),
    },
    {
      name: "Attachment examples",
      description: [
        "Reference CRUD module demonstrating optimistic-concurrency multi-file attachment binding, candidate file listing, and presigned download/preview flows.",
      ].join("\n"),
    },
    {
      name: "System",
      description: [
        "Unauthenticated Kubernetes-compatible liveness (`/livez`) and dependency readiness (`/readyz`) health probes.",
      ].join("\n"),
    },
  ],
};

const validationSeparators = { "zh-CN": "；", "en-US": "; ", "ja-JP": "。" } as const;

function readIssueInput(input: unknown, path: readonly PropertyKey[]): unknown {
  for (const key of path) {
    if (input === null || typeof input !== "object" || !Object.hasOwn(input, key)) {
      return undefined;
    }
    input = Reflect.get(input, key);
  }
  return input;
}

export function formatValidationIssues(
  issues: readonly $ZodIssue[],
  locale: Locale,
  input: unknown,
) {
  const translate = createApiTranslator(locale);
  const translateIssue = (
    issue: $ZodIssue,
    parent: unknown,
  ): { message: string; [key: string]: unknown } => {
    // Structural messages need the input type, but issue details only expose public metadata.
    const { input: _input, ...publicIssue } = issue;
    const value = readIssueInput(parent, issue.path);
    const message = formatValidationIssue(issue, locale, translate, value);
    if (issue.code === "invalid_union") {
      return {
        ...publicIssue,
        message,
        errors: issue.errors.map((branch) => branch.map((error) => translateIssue(error, value))),
      };
    }
    if (issue.code === "invalid_key" || issue.code === "invalid_element") {
      return {
        ...publicIssue,
        message,
        issues: issue.issues.map((error) => translateIssue(error, value)),
      };
    }
    return { ...publicIssue, message };
  };
  const details = issues.map((issue) => translateIssue(issue, input));
  const messages = Array.from(
    new Set(details.map((issue) => issue.message.trim()).filter(Boolean)),
  );
  const separator = validationSeparators[locale];
  const message =
    messages
      .slice(0, 3)
      .map((entry, index, items) =>
        locale === "ja-JP" && index < items.length - 1 ? entry.replace(/。$/u, "") : entry,
      )
      .join(separator) || translate("errors.invalidInput");
  return { message, details };
}

export function createOpenAPIApp() {
  return new OpenAPIHono<AppBindings>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const input = "data" in result ? result.data : undefined;
        const requestId = c.get("requestId");
        return jsonLocalizedError(c, 400, (locale) => ({
          code: ERROR_CODES.VALIDATION_ERROR,
          ...formatValidationIssues(result.error.issues, locale, input),
          messageKey: "errors.invalidInput",
          requestId,
        }));
      }
      return undefined;
    },
  });
}
