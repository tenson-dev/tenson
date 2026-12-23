import { isDeepStrictEqual } from "node:util";

import { z } from "@hono/zod-openapi";
import type { Observers } from "@tenson/agent/server";
import {
  decryptField,
  encryptField,
  isCurrentFieldCiphertext,
  schema,
  type Database,
  type FieldCryptoKeyRing,
} from "@tenson/db";
import { validationMessage } from "@tenson/shared";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError } from "../../../lib/errors";
import { logger, reloadAgentTelemetryObservers } from "../../../lib/observability";
import { REDIS_KEY_PREFIXES } from "../../../lib/redis-namespaces";
import type { ApiRuntime } from "../../../lib/runtime";
import { isHostAllowlisted, resolveSafeNetworkTarget } from "../../../lib/ssrf";
import { recordAuditDiff } from "../../../middlewares/audit";

export interface ObservabilityOptions {
  readonly observerAllowedHosts?: readonly string[];
  readonly envObservers?: Observers;
  readonly onUpdated?: () => Promise<void>;
}

const table = schema.agentObservabilityConfig;
const phoenixAad = {
  table: "agent_observability_config",
  column: "phoenix_api_key_encrypted",
  recordId: "1",
};
const langfuseAad = {
  table: "agent_observability_config",
  column: "langfuse_secret_key_encrypted",
  recordId: "1",
};

const OBSERVABILITY_CHANNEL = `${REDIS_KEY_PREFIXES.agent}observability:updated`;
const DEFAULT_REFRESH_INTERVAL_MS = 60_000;

const defaults: Omit<typeof table.$inferSelect, "updatedAt"> = {
  id: 1,
  phoenixEnabled: false,
  phoenixEndpoint: "",
  phoenixApiKeyEncrypted: null,
  langfuseEnabled: false,
  langfuseBaseUrl: "",
  langfusePublicKey: "",
  langfuseSecretKeyEncrypted: null,
  configVersion: 1,
};

const invalid = validationMessage("validation.observabilityConfigInvalid");

const secretInput = z
  .string()
  .trim()
  .min(1, invalid)
  .max(4096, invalid)
  .regex(/^[!-~]+$/, invalid)
  .nullable()
  .optional();

const baseSettings = z.object({
  phoenixEnabled: z.boolean(),
  phoenixEndpoint: z.string().trim().max(2048, invalid),
  langfuseEnabled: z.boolean(),
  langfuseBaseUrl: z.string().trim().max(2048, invalid),
  langfusePublicKey: z.string().trim().max(512, invalid),
});

export const observabilitySettings = baseSettings
  .extend({
    hasPhoenixApiKey: z.boolean(),
    hasLangfuseSecretKey: z.boolean(),
    envFallback: z.object({
      phoenix: z.boolean(),
      langfuse: z.boolean(),
    }),
  })
  .openapi("ObservabilitySettings");

export const observabilityUpdate = baseSettings
  .extend({
    phoenixApiKey: secretInput,
    langfuseSecretKey: secretInput,
  })
  .strict()
  .openapi("ObservabilityUpdate");

export type ObservabilityConfigRow = typeof table.$inferSelect;

export async function readObservabilityRow(
  db: Database,
): Promise<ObservabilityConfigRow | undefined> {
  const [row] = await db.select().from(table).where(eq(table.id, 1));
  return row;
}

export function publicObservabilitySettings(
  row: ObservabilityConfigRow | undefined,
  envObservers?: Observers,
): z.output<typeof observabilitySettings> {
  const effective = row ?? defaults;
  const fallbackActive = !row;
  return {
    ...baseSettings.parse(effective),
    hasPhoenixApiKey: Boolean(effective.phoenixApiKeyEncrypted),
    hasLangfuseSecretKey: Boolean(effective.langfuseSecretKeyEncrypted),
    envFallback: {
      phoenix: fallbackActive && Boolean(envObservers?.phoenix),
      langfuse: fallbackActive && Boolean(envObservers?.langfuse),
    },
  };
}

function normalizePhoenixEndpoint(endpoint: string): string {
  return endpoint
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1\/traces$/, "");
}

function normalizeLangfuseBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function validateCollectorUrl(endpoint: string, allowedHosts?: readonly string[]) {
  const url = URL.parse(endpoint);
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && isHostAllowlisted(url, allowedHosts))
    )
  ) {
    throw DomainError.badRequest("errors.badRequest");
  }
}

function decryptSecret(
  value: string,
  keys: FieldCryptoKeyRing,
  aad: typeof phoenixAad | typeof langfuseAad,
) {
  return decryptField(value, { ...keys, allowLegacyFormats: false }, aad);
}

export function resolveEffectiveObservers(
  row: ObservabilityConfigRow | undefined,
  keys: FieldCryptoKeyRing,
  envObservers?: Observers,
): Observers {
  if (!row) {
    return envObservers ? { ...envObservers } : {};
  }
  const observers: Observers = {};
  if (row.phoenixEnabled && row.phoenixEndpoint.trim()) {
    const apiKey = row.phoenixApiKeyEncrypted
      ? decryptSecret(row.phoenixApiKeyEncrypted, keys, phoenixAad)
      : undefined;
    observers.phoenix = {
      url: normalizePhoenixEndpoint(row.phoenixEndpoint),
      authorization: apiKey ? `Bearer ${apiKey}` : undefined,
    };
  }
  if (
    row.langfuseEnabled &&
    row.langfuseBaseUrl.trim() &&
    row.langfusePublicKey.trim() &&
    row.langfuseSecretKeyEncrypted
  ) {
    const secretKey = decryptSecret(row.langfuseSecretKeyEncrypted, keys, langfuseAad);
    const credentials = Buffer.from(`${row.langfusePublicKey.trim()}:${secretKey}`).toString(
      "base64",
    );
    observers.langfuse = {
      url: normalizeLangfuseBaseUrl(row.langfuseBaseUrl),
      authorization: `Basic ${credentials}`,
    };
  }
  return observers;
}

export async function saveObservabilitySettings(
  runtime: Pick<ApiRuntime, "db" | "fieldCryptoKeyRing">,
  options: ObservabilityOptions,
  { phoenixApiKey, langfuseSecretKey, ...raw }: z.output<typeof observabilityUpdate>,
) {
  const phoenixEndpoint = raw.phoenixEndpoint ? normalizePhoenixEndpoint(raw.phoenixEndpoint) : "";
  const langfuseBaseUrl = raw.langfuseBaseUrl ? normalizeLangfuseBaseUrl(raw.langfuseBaseUrl) : "";
  const langfusePublicKey = raw.langfusePublicKey.trim();

  if (raw.phoenixEnabled || phoenixEndpoint) {
    validateCollectorUrl(phoenixEndpoint, options.observerAllowedHosts);
    if (raw.phoenixEnabled) {
      await resolveSafeNetworkTarget(phoenixEndpoint, {
        allowedHosts: options.observerAllowedHosts,
      });
    }
  }
  if (raw.langfuseEnabled || langfuseBaseUrl) {
    validateCollectorUrl(langfuseBaseUrl, options.observerAllowedHosts);
    if (raw.langfuseEnabled) {
      if (!langfusePublicKey) {
        throw DomainError.badRequest("errors.badRequest");
      }
      await resolveSafeNetworkTarget(langfuseBaseUrl, {
        allowedHosts: options.observerAllowedHosts,
      });
    }
  }

  const diff = await runtime.db.transaction(async (tx) => {
    const [existing] = await tx.select().from(table).where(eq(table.id, 1)).for("update");
    const before = existing ?? { ...defaults, updatedAt: new Date() };

    // Retained credentials must never be redirected to a different destination.
    if (
      before.phoenixApiKeyEncrypted &&
      before.phoenixEndpoint !== phoenixEndpoint &&
      phoenixApiKey === undefined
    ) {
      throw DomainError.badRequest("errors.badRequest");
    }
    if (
      before.langfuseSecretKeyEncrypted &&
      before.langfuseBaseUrl !== langfuseBaseUrl &&
      langfuseSecretKey === undefined
    ) {
      throw DomainError.badRequest("errors.badRequest");
    }

    const phoenixApiKeyEncrypted =
      phoenixApiKey === undefined
        ? before.phoenixApiKeyEncrypted
        : phoenixApiKey === null
          ? null
          : encryptField(phoenixApiKey, runtime.fieldCryptoKeyRing, phoenixAad);

    const langfuseSecretKeyEncrypted =
      langfuseSecretKey === undefined
        ? before.langfuseSecretKeyEncrypted
        : langfuseSecretKey === null
          ? null
          : encryptField(langfuseSecretKey, runtime.fieldCryptoKeyRing, langfuseAad);

    if (raw.langfuseEnabled && !langfuseSecretKeyEncrypted) {
      throw DomainError.badRequest("errors.badRequest");
    }

    const nextValues = {
      phoenixEnabled: raw.phoenixEnabled,
      phoenixEndpoint,
      phoenixApiKeyEncrypted,
      langfuseEnabled: raw.langfuseEnabled,
      langfuseBaseUrl,
      langfusePublicKey,
      langfuseSecretKeyEncrypted,
    };

    const [saved] = await tx
      .insert(table)
      .values({ id: 1, ...nextValues, configVersion: 1 })
      .onConflictDoUpdate({
        target: table.id,
        set: {
          ...nextValues,
          configVersion: sql`${table.configVersion} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning();

    return {
      before: publicObservabilitySettings(existing, options.envObservers),
      after: publicObservabilitySettings(saved, options.envObservers),
    };
  });

  recordAuditDiff({
    ...diff,
    meta: {
      phoenixKeyChanged: phoenixApiKey !== undefined,
      langfuseKeyChanged: langfuseSecretKey !== undefined,
    },
  });

  await options.onUpdated?.();
  return diff.after;
}

export async function* rotateObservabilityCredentials(
  db: Database,
  keys: FieldCryptoKeyRing,
  { dryRun }: { dryRun: boolean },
) {
  const result = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(table).where(eq(table.id, 1)).for("update");
    if (!row) return;

    let scanned = 0;
    let changed = 0;
    const updates: Partial<typeof table.$inferInsert> = {};

    if (row.phoenixApiKeyEncrypted) {
      scanned += 1;
      const raw = decryptSecret(row.phoenixApiKeyEncrypted, keys, phoenixAad);
      if (!isCurrentFieldCiphertext(row.phoenixApiKeyEncrypted, keys)) {
        changed += 1;
        updates.phoenixApiKeyEncrypted = encryptField(raw, keys, phoenixAad);
      }
    }
    if (row.langfuseSecretKeyEncrypted) {
      scanned += 1;
      const raw = decryptSecret(row.langfuseSecretKeyEncrypted, keys, langfuseAad);
      if (!isCurrentFieldCiphertext(row.langfuseSecretKeyEncrypted, keys)) {
        changed += 1;
        updates.langfuseSecretKeyEncrypted = encryptField(raw, keys, langfuseAad);
      }
    }

    if (!scanned) return;
    if (changed > 0 && !dryRun) {
      await tx
        .update(table)
        .set({ ...updates, updatedAt: new Date() })
        .where(eq(table.id, 1));
    }

    return {
      target: "agent_observability_config",
      scanned,
      changed,
      unchanged: scanned - changed,
      complete: true,
      dryRun,
    };
  });

  if (result) yield result;
}

export interface ObservabilityController {
  readonly getObservers: () => Observers;
  readonly sync: () => Promise<Observers>;
  readonly notifyChanged: () => Promise<void>;
  readonly start: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export function createObservabilityController(deps: {
  readonly db: Database;
  readonly redis: Redis;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly envObservers?: Observers;
  readonly onReload?: (observers: Observers) => Promise<void>;
  readonly refreshIntervalMs?: number;
}): ObservabilityController {
  let current: Observers = deps.envObservers ? { ...deps.envObservers } : {};
  let subscriber: Redis | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const onReload = deps.onReload ?? reloadAgentTelemetryObservers;

  async function sync(): Promise<Observers> {
    if (closed) return current;
    const row = await readObservabilityRow(deps.db);
    const next = resolveEffectiveObservers(row, deps.fieldCryptoKeyRing, deps.envObservers);
    if (!isDeepStrictEqual(current, next)) {
      current = next;
      await onReload(next);
    }
    return current;
  }

  async function notifyChanged(): Promise<void> {
    await sync();
    try {
      await deps.redis.publish(OBSERVABILITY_CHANNEL, String(Date.now()));
    } catch (err) {
      logger.warn(
        { scope: "agent:observability", err },
        "Failed to broadcast observability update",
      );
    }
  }

  async function start(): Promise<void> {
    if (closed) return;
    await sync();
    try {
      subscriber = deps.redis.duplicate();
      subscriber.on("error", (err) => {
        logger.warn({ scope: "agent:observability", err }, "Observability subscriber error");
      });
      subscriber.on("message", (channel) => {
        if (channel === OBSERVABILITY_CHANNEL) {
          void sync().catch((err) =>
            logger.warn({ scope: "agent:observability", err }, "Failed to sync observability"),
          );
        }
      });
      await subscriber.subscribe(OBSERVABILITY_CHANNEL);
    } catch (err) {
      logger.warn(
        { scope: "agent:observability", err },
        "Failed to subscribe to observability updates; falling back to periodic refresh",
      );
      subscriber?.disconnect();
      subscriber = undefined;
    }

    const intervalMs = deps.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
    if (intervalMs > 0) {
      timer = setInterval(() => {
        void sync().catch((err) =>
          logger.warn({ scope: "agent:observability", err }, "Periodic observability sync failed"),
        );
      }, intervalMs);
      timer.unref();
    }
  }

  async function close(): Promise<void> {
    closed = true;
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    if (subscriber) {
      const sub = subscriber;
      subscriber = undefined;
      try {
        await sub.unsubscribe(OBSERVABILITY_CHANNEL);
      } catch {
        // Ignore teardown errors during shutdown.
      }
      sub.disconnect();
    }
  }

  return {
    getObservers: () => current,
    sync,
    notifyChanged,
    start,
    close,
  };
}
