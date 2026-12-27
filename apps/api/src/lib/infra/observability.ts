import {
  agentObserverEnvSchema,
  agentObservers,
  observabilityEnvSchema,
} from "./observability/config";
import { loadWorkspaceEnvFile } from "./observability/env-file";
import { configureLogger, logger, resolveDefaultLogLevel } from "./observability/logger";
import { closeApiSentry, initApiSentry } from "./observability/sentry";
import { initTelemetry, shutdownTelemetry } from "./observability/telemetry";

export {
  agentObserverEnvFields,
  agentObservers,
  observabilityEnvFields,
} from "./observability/config";
export * from "./observability/context";
export * from "./observability/env-file";
export * from "./observability/logger";
export * from "./observability/sentry";
export {
  createOtlpMetricReader,
  DynamicAgentSpanProcessor,
  initTelemetry,
  parseOtlpHeaders,
  reloadAgentTelemetryObservers,
  type TelemetryHandle,
  type TelemetryOptions,
} from "./observability/telemetry";

/**
 * Shared pre-boot observability initializer for API and standalone Worker entrypoints.
 * Must execute BEFORE dynamically importing `server-main` or `worker-main` so the ESM
 * OpenTelemetry instrumentation hook wraps `pg`, `ioredis`, and `node:http`.
 */
export function bootstrapProcessObservability(
  role: "api" | "worker",
  rawEnv: NodeJS.ProcessEnv = process.env,
): void {
  loadWorkspaceEnvFile();

  const serviceName = rawEnv.OTEL_SERVICE_NAME?.trim() || `tenson-${role}`;
  const parsed = observabilityEnvSchema.safeParse(rawEnv);

  if (!parsed.success) {
    // Defer hard validation errors to full `parseApiEnv`/`parseWorkerEnv` so all env issues
    // are reported together; keep logger minimally configured in the meantime.
    configureLogger({
      level: resolveDefaultLogLevel(rawEnv.LOG_LEVEL),
      serviceName,
    });
    return;
  }

  const obsEnv = parsed.data;
  configureLogger({ level: obsEnv.LOG_LEVEL, serviceName });

  const enableAgentObservers = role === "api";
  const observerEnv = enableAgentObservers
    ? agentObserverEnvSchema.safeParse(rawEnv).data
    : undefined;
  initTelemetry({
    observers: observerEnv && agentObservers(observerEnv),
    enableAgentObservers,
    serviceName,
    otlpEndpoint: obsEnv.OTEL_EXPORTER_OTLP_ENDPOINT,
    otlpHeaders: obsEnv.OTEL_EXPORTER_OTLP_HEADERS,
    slowSqlThresholdMs: obsEnv.SLOW_SQL_THRESHOLD_MS,
  });

  initApiSentry({
    dsn: obsEnv.SENTRY_DSN,
    environment: obsEnv.SENTRY_ENVIRONMENT,
    release: obsEnv.SENTRY_RELEASE,
    tracesSampleRate: obsEnv.SENTRY_TRACES_SAMPLE_RATE,
  });
}

/**
 * Flushes and shuts down all active observability sinks (OpenTelemetry, Sentry, Pino)
 * through one unified teardown interface.
 */
export async function shutdownObservability(sentryTimeoutMs = 2_000): Promise<void> {
  await Promise.allSettled([shutdownTelemetry(), closeApiSentry(sentryTimeoutMs)]);
  logger.flush();
}
