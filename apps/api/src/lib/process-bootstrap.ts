import { loadWorkspaceEnvFile } from "./env-file";
import { initApiSentry } from "./sentry";
import { initTelemetry } from "./telemetry";

function parseOptionalPositiveInt(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseOptionalSampleRate(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : undefined;
}

/**
 * Shared pre-boot observability initializer for API and standalone Worker entrypoints.
 * Must execute BEFORE dynamically importing `server-main` or `worker-main` so the ESM
 * OpenTelemetry instrumentation hook wraps `pg`, `ioredis`, and `node:http`.
 */
export function bootstrapProcessObservability(defaultServiceName: string): void {
  loadWorkspaceEnvFile();

  initTelemetry({
    serviceName: process.env.OTEL_SERVICE_NAME?.trim() || defaultServiceName,
    otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    otlpHeaders: process.env.OTEL_EXPORTER_OTLP_HEADERS,
    slowSqlThresholdMs: parseOptionalPositiveInt(process.env.SLOW_SQL_THRESHOLD_MS),
  });

  initApiSentry({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT,
    release: process.env.SENTRY_RELEASE,
    tracesSampleRate: parseOptionalSampleRate(process.env.SENTRY_TRACES_SAMPLE_RATE),
  });
}
