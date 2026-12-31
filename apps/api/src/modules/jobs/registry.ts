import type { Database } from "@tenson/db";
import {
  isValidationKey,
  BUILTIN_AGENT_HISTORY_CLEANUP_JOB,
  BUILTIN_APPROVAL_CLEANUP_JOB,
  BUILTIN_AUTH_RECORDS_CLEANUP_JOB,
  BUILTIN_LOG_CLEANUP_JOB,
  BUILTIN_USAGE_ROLLUP_JOB,
  type JobTriggerType,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { exportRetentionDaysSetting } from "@tenson/shared/settings";
import { sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";

import type operations from "../../i18n/messages/zh-CN/operations";
import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
import { expireApprovals } from "../agent/approvals/cleanup";
import {
  cleanupExpiredAgentHistoryPayloadSchema,
  executeExpiredAgentHistoryCleanup,
} from "../agent/chat/cleanup";
import { executeExpiredExportsCleanup } from "../exports/cleanup";
import { cleanupExpiredLogsPayloadSchema, executeExpiredLogsCleanup } from "../logs/cleanup";
import { rollupUsage } from "../metering/rollup";
import type { createNotificationHub } from "../notifications";
import {
  cleanupExpiredAuthRecordsPayloadSchema,
  executeExpiredAuthRecordsCleanup,
} from "../sessions/cleanup";
import type { SettingsReader } from "../settings/reader";
import type { FileStorageService, ObjectStorageClient } from "../storage";
import type { jobHandlerDescriptorSchema } from "./schema";

const HANDLER_KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{1,63}$/;

export const BUILTIN_JOB_HANDLER_KEYS = {
  SYSTEM_HEALTH_CHECK: "system.health-check",
  USAGE_ROLLUP: BUILTIN_USAGE_ROLLUP_JOB.handlerKey,
  CLEANUP_EXPIRED_EXPORTS: "cleanup-expired-exports",
  CLEANUP_EXPIRED_LOGS: BUILTIN_LOG_CLEANUP_JOB.handlerKey,
  CLEANUP_EXPIRED_APPROVALS: BUILTIN_APPROVAL_CLEANUP_JOB.handlerKey,
  CLEANUP_EXPIRED_AUTH_RECORDS: BUILTIN_AUTH_RECORDS_CLEANUP_JOB.handlerKey,
  CLEANUP_EXPIRED_AGENT_HISTORY: BUILTIN_AGENT_HISTORY_CLEANUP_JOB.handlerKey,
} as const;

export interface JobHandlerContext {
  readonly signal: AbortSignal;
  readonly logId: number;
  readonly jobId: number;
  readonly jobName: string;
  readonly triggerType: JobTriggerType;
  readonly attempt: number;
  readonly locale: Locale;
  readonly db: Database;
  readonly redis: Redis;
  readonly objectStorage: ObjectStorageClient;
  readonly fileStorage: FileStorageService;
  readonly settings: SettingsReader;
  readonly notifications: Pick<ReturnType<typeof createNotificationHub>, "cancelPending">;
  /** Formats confirmed progress synchronously before the Worker aborts the run. */
  readonly registerTimeoutSummary: (formatProgress: () => string) => void;
}

export interface JobHandlerExecutionResult {
  readonly summary: string;
}

type JobHandlerMetadata = Pick<JobHandlerDescriptor, "name" | "description" | "payloadHint">;

export type JobHandlerDefinition<
  TPayload extends Record<string, unknown> = Record<string, unknown>,
> = {
  readonly handlerKey: string;
  readonly payloadSchema: z.ZodType<TPayload>;
  readonly defaultPayload: TPayload | null;
  readonly execute: (
    payload: TPayload,
    ctx: JobHandlerContext,
  ) => Promise<JobHandlerExecutionResult | void>;
} & (JobHandlerMetadata | { readonly metadataKey: keyof typeof operations.jobHandlers });

export type JobHandlerDescriptor = Readonly<z.output<typeof jobHandlerDescriptorSchema>>;

export interface JobHandlerRegistry {
  register: <TPayload extends Record<string, unknown>>(
    definition: JobHandlerDefinition<TPayload>,
  ) => void;
  has: (handlerKey: string) => boolean;
  get: (handlerKey: string) => JobHandlerDefinition | undefined;
  listDescriptors: (locale: Locale) => JobHandlerDescriptor[];
  validatePayload: (handlerKey: string, rawPayload: unknown) => Record<string, unknown> | null;
}

export function defineJobHandler<TPayload extends Record<string, unknown>>(
  definition: JobHandlerDefinition<TPayload>,
): JobHandlerDefinition<Record<string, unknown>> {
  return definition as unknown as JobHandlerDefinition<Record<string, unknown>>;
}

/**
 * Explicit allowlist registry for Scheduled Job handlers.
 * Eliminates dynamic string reflection / arbitrary shell execution by requiring every executable
 * handler to be registered in code with a Zod v4 payload schema.
 */
export function createJobHandlerRegistry(
  initialHandlers: readonly JobHandlerDefinition[] = [],
): JobHandlerRegistry {
  const handlers = new Map<string, JobHandlerDefinition>();

  function register<TPayload extends Record<string, unknown>>(
    definition: JobHandlerDefinition<TPayload>,
  ): void {
    const key = definition.handlerKey.trim();
    if (!HANDLER_KEY_PATTERN.test(key)) {
      throw new Error(`Invalid Scheduled Job handlerKey "${definition.handlerKey}"`);
    }
    if (handlers.has(key)) {
      throw new Error(`Scheduled Job handler "${key}" is already registered`);
    }
    handlers.set(key, definition as unknown as JobHandlerDefinition);
  }

  for (const handler of initialHandlers) {
    register(handler);
  }

  return {
    register,

    has(handlerKey: string): boolean {
      return handlers.has(handlerKey);
    },

    get(handlerKey: string): JobHandlerDefinition | undefined {
      return handlers.get(handlerKey);
    },

    listDescriptors(locale: Locale): JobHandlerDescriptor[] {
      const t = createApiTranslator(locale);
      return Array.from(handlers.values(), (handler) => {
        const metadata =
          "metadataKey" in handler
            ? {
                name: t(`jobHandlers.${handler.metadataKey}.name`),
                description: t(`jobHandlers.${handler.metadataKey}.description`),
                payloadHint: t(`jobHandlers.${handler.metadataKey}.payloadHint`),
              }
            : handler;

        return {
          handlerKey: handler.handlerKey,
          name: metadata.name,
          description: metadata.description,
          defaultPayload: handler.defaultPayload ? { ...handler.defaultPayload } : null,
          payloadHint: metadata.payloadHint,
        };
      });
    },

    validatePayload(handlerKey: string, rawPayload: unknown): Record<string, unknown> | null {
      const handler = handlers.get(handlerKey);
      if (!handler) {
        throw DomainError.badRequest("errors.unknownJobHandler", { handler: handlerKey });
      }

      if (
        rawPayload !== null &&
        rawPayload !== undefined &&
        (typeof rawPayload !== "object" || Array.isArray(rawPayload))
      ) {
        throw DomainError.badRequest("errors.jobPayloadObject");
      }

      const candidate = rawPayload === null || rawPayload === undefined ? {} : rawPayload;
      const parsed = handler.payloadSchema.safeParse(candidate);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message;
        throw DomainError.badRequest(
          message && isValidationKey(message) ? message : "errors.jobPayloadInvalid",
        );
      }

      return parsed.data;
    },
  };
}

const healthCheckPayloadSchema = z
  .object({
    includeDatabase: z.boolean().default(true),
    includeRedis: z.boolean().default(true),
  })
  .strict();

const cleanupExpiredExportsPayloadSchema = z
  .object({
    retentionDays: exportRetentionDaysSetting.schema.optional(),
    dryRun: z.boolean().default(false),
  })
  .strict();

export function createBuiltinJobHandlerRegistry(): JobHandlerRegistry {
  return createJobHandlerRegistry([
    defineJobHandler({
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.USAGE_ROLLUP,
      metadataKey: "usageRollup",
      payloadSchema: z.strictObject({}),
      defaultPayload: {},
      async execute(_, { db, signal, locale }) {
        const count = await rollupUsage(db, signal);
        return { summary: createApiTranslator(locale)("jobLogs.usageRollup", { count }) };
      },
    }),
    defineJobHandler({
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
      metadataKey: "systemHealthCheck",
      payloadSchema: healthCheckPayloadSchema,
      defaultPayload: { includeDatabase: true, includeRedis: true },
      async execute(payload, ctx) {
        const checks: string[] = [];
        if (payload.includeDatabase) {
          await ctx.db.execute(sql`SELECT 1`);
          checks.push("PostgreSQL=ok");
        }
        if (payload.includeRedis) {
          const pong: string = await ctx.redis.ping();
          if (pong !== "PONG") {
            throw new Error(`Unexpected Redis PING response: ${pong}`);
          }
          checks.push("Redis=ok");
        }
        return {
          summary:
            checks.length > 0 ? `巡检通过：${checks.join(", ")}` : "巡检跳过（未启用检查项）",
        };
      },
    }),
    defineJobHandler({
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS,
      metadataKey: "cleanupExpiredExports",
      payloadSchema: cleanupExpiredExportsPayloadSchema,
      defaultPayload: { dryRun: false },
      async execute(payload, ctx) {
        const result = await executeExpiredExportsCleanup({
          db: ctx.db,
          fileStorage: ctx.fileStorage,
          settings: ctx.settings,
          retentionDaysOverride: payload.retentionDays,
          dryRun: payload.dryRun,
          locale: ctx.locale,
          signal: ctx.signal,
          registerTimeoutSummary: ctx.registerTimeoutSummary,
        });
        return { summary: result.summary };
      },
    }),
    defineJobHandler({
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_LOGS,
      metadataKey: "cleanupExpiredLogs",
      payloadSchema: cleanupExpiredLogsPayloadSchema,
      defaultPayload: { dryRun: false },
      execute(payload, { db, locale, settings, objectStorage, signal, registerTimeoutSummary }) {
        return executeExpiredLogsCleanup({
          db,
          settings,
          objectStorage,
          locale,
          signal,
          payload,
          registerTimeoutSummary,
        });
      },
    }),
    defineJobHandler({
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_APPROVALS,
      metadataKey: "cleanupExpiredApprovals",
      payloadSchema: z.strictObject({}),
      defaultPayload: {},
      async execute(_payload, { db, signal, locale, notifications }) {
        const count = await expireApprovals(db, signal, notifications);
        return { summary: createApiTranslator(locale)("jobLogs.expiredApprovals", { count }) };
      },
    }),
    defineJobHandler({
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_AUTH_RECORDS,
      metadataKey: "cleanupExpiredAuthRecords",
      payloadSchema: cleanupExpiredAuthRecordsPayloadSchema,
      defaultPayload: { dryRun: false },
      execute(payload, { db, locale, signal, registerTimeoutSummary }) {
        return executeExpiredAuthRecordsCleanup({
          db,
          locale,
          payload,
          signal,
          registerTimeoutSummary,
        });
      },
    }),
    defineJobHandler({
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_AGENT_HISTORY,
      metadataKey: "cleanupExpiredAgentHistory",
      payloadSchema: cleanupExpiredAgentHistoryPayloadSchema,
      defaultPayload: { dryRun: false },
      execute(payload, { db, locale, settings, objectStorage, signal, registerTimeoutSummary }) {
        return executeExpiredAgentHistoryCleanup({
          db,
          settings,
          objectStorage,
          locale,
          signal,
          payload,
          registerTimeoutSummary,
        });
      },
    }),
  ]);
}
