import type { Observers } from "@tenson/agent/server";
import { z } from "zod";

export const DEFAULT_SLOW_SQL_THRESHOLD_MS = 500;

function emptyStringToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

/**
 * Single source of truth for API & Worker observability and graceful-shutdown env fields.
 * Shared between pre-boot telemetry/Sentry initialization and full `apps/api/src/env.ts` schemas.
 */
export const observabilityEnvFields = {
  LOG_LEVEL: z.preprocess(
    emptyStringToUndefined,
    z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  ),
  OTEL_SERVICE_NAME: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).default("tenson-api"),
  ),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(emptyStringToUndefined, z.url().optional()),
  OTEL_EXPORTER_OTLP_HEADERS: z.string().trim().optional().default(""),
  SLOW_SQL_THRESHOLD_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).default(DEFAULT_SLOW_SQL_THRESHOLD_MS),
  ),
  SENTRY_DSN: z.preprocess(emptyStringToUndefined, z.url().optional()),
  SENTRY_ENVIRONMENT: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  SENTRY_RELEASE: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  SENTRY_TRACES_SAMPLE_RATE: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().min(0).max(1).default(0),
  ),
  SHUTDOWN_DRAIN_DELAY_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(0).max(60_000).default(0),
  ),
  SHUTDOWN_TIMEOUT_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  ),
};

export const observabilityEnvSchema = z.object(observabilityEnvFields);

const collectorUrlSchema = z.preprocess(
  emptyStringToUndefined,
  z
    .url({ protocol: /^https?$/ })
    .refine((value) => {
      const url = URL.parse(value);
      return url && url.href === url.origin + url.pathname;
    }, "Expected an HTTP(S) URL without credentials, query or fragment")
    .optional(),
);

export const agentObserverEnvFields = {
  PHOENIX_COLLECTOR_ENDPOINT: collectorUrlSchema,
  PHOENIX_API_KEY: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  LANGFUSE_PUBLIC_KEY: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  LANGFUSE_SECRET_KEY: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  LANGFUSE_BASE_URL: collectorUrlSchema,
};
export const agentObserverEnvSchema = z.object(agentObserverEnvFields);

export function agentObservers(env: z.output<typeof agentObserverEnvSchema>): Observers {
  const observers: Observers = {};
  if (env.PHOENIX_COLLECTOR_ENDPOINT)
    observers.phoenix = {
      url: env.PHOENIX_COLLECTOR_ENDPOINT.replace(/\/+$/, "").replace(/\/v1\/traces$/, ""),
      authorization: env.PHOENIX_API_KEY && `Bearer ${env.PHOENIX_API_KEY}`,
    };
  if (env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY && env.LANGFUSE_BASE_URL) {
    const credentials = Buffer.from(
      `${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`,
    ).toString("base64");
    observers.langfuse = {
      url: env.LANGFUSE_BASE_URL.replace(/\/+$/, ""),
      authorization: `Basic ${credentials}`,
    };
  }
  return observers;
}
