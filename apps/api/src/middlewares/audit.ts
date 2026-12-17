import { AsyncLocalStorage } from "node:async_hooks";
import { isIP } from "node:net";

import { type AuditLogPayload, type Database, schema } from "@workspace/db";
import { REDACTED_VALUE, redactSensitiveData } from "@workspace/shared";
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";

import { resolveHttpError } from "../lib/errors";
import { getRequestPreferences } from "../lib/i18n";
import { logger } from "../lib/observability";
import { type AppBindings, resolveRequestClientIp } from "../lib/openapi";

const MAX_AUDIT_BODY_BYTES = 65_536;

export interface AuditRedactionDirectives {
  /** Top-level request fields to force-redact (never persisted into `payload.meta`). */
  redactRequestFields?: readonly string[];
  /** Top-level request fields explicitly cleared from route-level fail-closed redaction. */
  allowRequestFields?: readonly string[];
}

export interface AuditDiffCapture {
  before?: unknown;
  after?: unknown;
  meta?: Record<string, unknown>;
  /** User identified by a verified credential on a public route. */
  verifiedUserId?: string;
  /** Internal redaction directives consumed by audit recording; never persisted to DB. */
  redaction?: AuditRedactionDirectives;
}

export interface AuditRouteOptions {
  /** 导出等批量请求只记录业务摘要，校验失败时也不复制原始内容。 */
  omitRequestBody?: boolean;
  /**
   * Top-level request body fields that are redacted by default (fail-closed) unless the domain
   * module explicitly clears them via `redaction.allowRequestFields` (e.g. `configValue` on
   * `PATCH /api/configs/{id}` when a request fails before DB inspection).
   */
  failClosedRequestFields?: readonly string[] | "all";
  /**
   * When `true`, skips safe read-only HTTP methods (`GET`, `HEAD`, `OPTIONS`) and only records
   * mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`). Useful for mounted sub-apps such as
   * Bull Board where static assets and UI polling should not flood `sys_audit_logs`.
   */
  mutationsOnly?: boolean;
}

interface AuditDiffBox {
  current: AuditDiffCapture | undefined;
  persist?: (statusCode: number) => Promise<void>;
}

const auditDiffStorage = new AsyncLocalStorage<AuditDiffBox>();

function mergeStringArrays(
  a?: readonly string[],
  b?: readonly string[],
): readonly string[] | undefined {
  if (!a?.length && !b?.length) return undefined;
  return Array.from(new Set([...(a ?? []), ...(b ?? [])]));
}

function mergeAuditDiff(
  existing: AuditDiffCapture | undefined,
  diff: AuditDiffCapture,
): AuditDiffCapture {
  const redactRequestFields = mergeStringArrays(
    existing?.redaction?.redactRequestFields,
    diff.redaction?.redactRequestFields,
  );
  const allowRequestFields = mergeStringArrays(
    existing?.redaction?.allowRequestFields,
    diff.redaction?.allowRequestFields,
  );
  const redaction =
    redactRequestFields || allowRequestFields
      ? {
          ...(redactRequestFields ? { redactRequestFields } : {}),
          ...(allowRequestFields ? { allowRequestFields } : {}),
        }
      : undefined;

  return {
    ...existing,
    ...diff,
    ...(existing?.meta || diff.meta ? { meta: { ...existing?.meta, ...diff.meta } } : {}),
    ...(redaction ? { redaction } : {}),
  };
}

/**
 * Records structured Audit Log diff/metadata/redaction directives into the current request's
 * AsyncLocalStorage audit scope. Safely acts as a no-op outside an audited request context.
 */
export function recordAuditDiff(diff: AuditDiffCapture): void {
  const box = auditDiffStorage.getStore();
  if (!box) return;
  box.current = mergeAuditDiff(box.current, diff);
}

/** Persists the committed change before Redis invalidation or SSE can fail. */
export async function recordCommittedAuditDiff(diff: AuditDiffCapture, statusCode = 200) {
  recordAuditDiff(diff);
  await auditDiffStorage.getStore()?.persist?.(statusCode);
}

/**
 * Runs an async operation inside a fresh request-scoped audit capture context and returns both
 * the operation's result and the merged `AuditDiffCapture` (useful for direct unit testing).
 */
export async function runWithAuditContext<T>(
  fn: () => Promise<T>,
  onCommitted?: (diff: AuditDiffCapture) => void,
): Promise<{ result: T; diff: AuditDiffCapture | undefined }> {
  const box: AuditDiffBox = {
    current: undefined,
    persist: async () => {
      if (box.current) onCommitted?.(box.current);
    },
  };
  const result = await auditDiffStorage.run(box, fn);
  return { result, diff: box.current };
}

function normalizePgInet(ip: string | null): string | null {
  if (!ip) return null;
  const trimmed = ip.trim();
  return isIP(trimmed) !== 0 ? trimmed : null;
}

async function safelyCaptureRequestBody(c: Context<AppBindings>): Promise<unknown> {
  const method = c.req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return undefined;
  }

  const contentType = c.req.header("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    return undefined;
  }

  const rawLength = c.req.header("content-length");
  if (rawLength) {
    const parsedLength = Number.parseInt(rawLength, 10);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_AUDIT_BODY_BYTES) {
      return { _truncated: true, contentLength: parsedLength };
    }
  }

  try {
    const cloned = c.req.raw.clone();
    const text = await cloned.text();
    if (!text) return undefined;
    if (Buffer.byteLength(text, "utf8") > MAX_AUDIT_BODY_BYTES) {
      return { _truncated: true, contentLength: Buffer.byteLength(text, "utf8") };
    }
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function applyRequestRedactionDirectives(
  rawRequestBody: unknown,
  diff: AuditDiffCapture | undefined,
  routeOptions: AuditRouteOptions | undefined,
): unknown {
  if (rawRequestBody === undefined) return undefined;
  const failClosedFields = routeOptions?.failClosedRequestFields;
  if (
    typeof rawRequestBody !== "object" ||
    rawRequestBody === null ||
    Array.isArray(rawRequestBody)
  ) {
    return failClosedFields === "all" ? REDACTED_VALUE : rawRequestBody;
  }

  const forceRedact = new Set(diff?.redaction?.redactRequestFields ?? []);
  const explicitAllow = new Set(diff?.redaction?.allowRequestFields ?? []);
  let patched: Record<string, unknown> | null = null;
  const record = rawRequestBody as Record<string, unknown>;
  const failClosed = failClosedFields === "all" ? Object.keys(record) : (failClosedFields ?? []);

  for (const field of failClosed) {
    if (field in record && !explicitAllow.has(field)) {
      patched ??= { ...record };
      patched[field] = REDACTED_VALUE;
    }
  }

  for (const field of forceRedact) {
    if (field in record) {
      patched ??= { ...record };
      patched[field] = REDACTED_VALUE;
    }
  }

  return patched ?? rawRequestBody;
}

export interface CreateAuditMiddlewareFactoryOptions {
  db: Database;
}

export function createAuditMiddlewareFactory(
  options: CreateAuditMiddlewareFactoryOptions,
): (action: string, routeOptions?: AuditRouteOptions) => MiddlewareHandler<AppBindings> {
  return (action: string, routeOptions?: AuditRouteOptions) =>
    createMiddleware<AppBindings>(async (c, next) => {
      if (routeOptions?.mutationsOnly) {
        const method = c.req.method.toUpperCase();
        if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
          await next();
          return;
        }
      }

      const startedAt = Date.now();
      const actorBefore = c.get("auth");
      const rawRequestBody = routeOptions?.omitRequestBody
        ? undefined
        : await safelyCaptureRequestBody(c);
      const diffBox: AuditDiffBox = { current: undefined };

      let persisted = false;
      const persist = async (statusCode: number) => {
        if (persisted) return;
        persisted = true;
        const durationMs = Math.max(0, Date.now() - startedAt);
        const actor = actorBefore ?? c.get("auth");
        const diff = diffBox.current;
        const ip = normalizePgInet(resolveRequestClientIp(c));

        const rawPayload: Record<string, unknown> = {};
        if (rawRequestBody !== undefined) {
          rawPayload.request = applyRequestRedactionDirectives(rawRequestBody, diff, routeOptions);
        }
        if (diff && "before" in diff) {
          rawPayload.before = diff.before;
        }
        if (diff && "after" in diff) {
          rawPayload.after = diff.after;
        }
        if (diff?.meta && Object.keys(diff.meta).length > 0) {
          rawPayload.meta = diff.meta;
        }

        const sanitizedPayload: AuditLogPayload | null =
          Object.keys(rawPayload).length > 0
            ? (redactSensitiveData(rawPayload) as AuditLogPayload)
            : null;

        try {
          await options.db.insert(schema.sysAuditLogs).values({
            userId: actor?.userId ?? c.get("authz")?.userId ?? diff?.verifiedUserId ?? null,
            apiKeyId: c.get("apiKeyId") ?? null,
            impersonatedBy: actor?.impersonatedBy ?? null,
            sessionId: actor?.sessionId ?? null,
            action,
            method: c.req.method.toUpperCase(),
            path: c.req.path,
            durationMs,
            statusCode,
            payload: sanitizedPayload,
            ip,
          });
        } catch (auditError) {
          logger.error(
            {
              scope: "audit-log",
              action,
              method: c.req.method,
              path: c.req.path,
              statusCode,
              userId: actor?.userId ?? null,
              impersonatedBy: actor?.impersonatedBy ?? null,
              err: auditError,
            },
            "[audit-log] Failed to persist audit record",
          );
        }
      };
      diffBox.persist = persist;

      let caughtError: unknown;
      try {
        await auditDiffStorage.run(diffBox, () => next());
      } catch (error) {
        caughtError = error;
        throw error;
      } finally {
        await persist(
          caughtError !== undefined
            ? resolveHttpError(caughtError, getRequestPreferences(c).locale).status
            : (c.res?.status ?? 200),
        );
      }
    });
}
