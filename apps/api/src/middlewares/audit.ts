import { isIP } from "node:net";

import { DEFAULT_TRUSTED_PROXIES, extractClientIp } from "@workspace/auth/server";
import {
  AuthorizationGuardError,
  type AuditLogPayload,
  type Database,
  schema,
} from "@workspace/db";
import { REDACTED_VALUE, redactSensitiveData } from "@workspace/shared";
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";

import { DomainError } from "../lib/errors";
import type { AppBindings, AuditDiffCapture } from "../lib/openapi";

const MAX_AUDIT_BODY_BYTES = 65_536;

export type AuditDiffRecorder = (diff: AuditDiffCapture) => void;

export function setAuditDiff(c: Context<AppBindings>, diff: AuditDiffCapture): void {
  const existing = c.get("auditDiff");
  c.set("auditDiff", {
    ...existing,
    ...diff,
    ...(existing?.meta || diff.meta ? { meta: { ...existing?.meta, ...diff.meta } } : {}),
  });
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

function resolveStatusCode(c: Context<AppBindings>, caughtError: unknown): number {
  if (caughtError instanceof DomainError) {
    return caughtError.status;
  }
  if (caughtError instanceof AuthorizationGuardError) {
    return caughtError.code === "FORBIDDEN" ? 403 : caughtError.code === "CONFLICT" ? 409 : 400;
  }
  if (caughtError instanceof HTTPException) {
    return caughtError.status;
  }
  if (caughtError !== undefined) {
    return 500;
  }
  return c.res?.status ?? 200;
}

export interface CreateAuditMiddlewareFactoryOptions {
  db: Database;
  trustedProxies?: string[];
}

export function createAuditMiddlewareFactory(
  options: CreateAuditMiddlewareFactoryOptions,
): (action: string) => MiddlewareHandler<AppBindings> {
  const trustedProxies = options.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];

  return (action: string) =>
    createMiddleware<AppBindings>(async (c, next) => {
      const startedAt = Date.now();
      const actorBefore = c.get("auth");
      const rawRequestBody = await safelyCaptureRequestBody(c);

      let caughtError: unknown;
      try {
        await next();
      } catch (error) {
        caughtError = error;
        throw error;
      } finally {
        const durationMs = Math.max(0, Date.now() - startedAt);
        const statusCode = resolveStatusCode(c, caughtError);
        const actor = actorBefore ?? c.get("auth");
        const diff = c.get("auditDiff");
        const ip = normalizePgInet(extractClientIp(c.req.raw.headers, trustedProxies));

        const rawPayload: Record<string, unknown> = {};
        if (rawRequestBody !== undefined) {
          if (
            typeof rawRequestBody === "object" &&
            rawRequestBody !== null &&
            !Array.isArray(rawRequestBody) &&
            "configValue" in rawRequestBody
          ) {
            const bodyRecord = rawRequestBody as Record<string, unknown>;
            // Fail-closed: if `configValue` is patched without a sibling `configKey` (e.g. failed
            // PATCH /api/configs/{id} before service inspection), redact unless explicitly marked non-sensitive.
            const mustRedactConfigValue =
              diff?.meta?.sensitiveConfigValue === true ||
              (!("configKey" in bodyRecord) && diff?.meta?.sensitiveConfigValue !== false);
            rawPayload.request = mustRedactConfigValue
              ? { ...bodyRecord, configValue: REDACTED_VALUE }
              : bodyRecord;
          } else {
            rawPayload.request = rawRequestBody;
          }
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
            userId: actor?.userId ?? null,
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
          console.error("[audit-log] Failed to persist audit record", {
            action,
            method: c.req.method,
            path: c.req.path,
            statusCode,
            userId: actor?.userId ?? null,
            impersonatedBy: actor?.impersonatedBy ?? null,
            error: auditError instanceof Error ? auditError.message : String(auditError),
          });
        }
      }
    });
}
