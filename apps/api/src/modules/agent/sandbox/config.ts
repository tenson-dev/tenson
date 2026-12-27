import { isDeepStrictEqual } from "node:util";

import { z } from "@hono/zod-openapi";
import {
  createContainerGateway,
  createRemoteSandbox,
  isolatedRunner,
  type SandboxRunner,
} from "@tenson/agent/code-mode";
import {
  schema,
  encryptField,
  decryptField,
  isCurrentFieldCiphertext,
  type FieldCryptoKeyRing,
  type Database,
} from "@tenson/db";
import { validationMessage } from "@tenson/shared";
import { eq } from "drizzle-orm";

import { withTimeout } from "../../../lib/async-utils";
import { DomainError } from "../../../lib/errors";
import {
  createSafeNetworkFetch,
  resolveSafeNetworkTarget,
  isHostAllowlisted,
} from "../../../lib/infra/ssrf";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { recordAuditDiff } from "../../../middlewares/audit";

export interface SandboxOptions {
  sandboxRunner?: SandboxRunner;
  sandboxAllowedHosts?: readonly string[];
}
const table = schema.agentSandboxConfig;
const aad = { table: "agent_sandbox_config", column: "credential_encrypted", recordId: "1" };
const defaults: typeof table.$inferSelect = {
  id: 1,
  mode: "disabled",
  endpoint: "",
  credentialEncrypted: null,
  cpuLimit: 1,
  memoryMb: 256,
  diskMb: 128,
  timeoutMs: 10000,
  maxOutputBytes: 16384,
};
const sandboxInvalid = validationMessage("validation.sandboxConfigInvalid");
const settings = z.object({
  mode: z.enum(schema.sandboxModes),
  endpoint: z.string().trim().max(2048, sandboxInvalid),
  cpuLimit: z.number().min(0.1, sandboxInvalid).max(8, sandboxInvalid),
  memoryMb: z.int(sandboxInvalid).min(32, sandboxInvalid).max(4096, sandboxInvalid),
  diskMb: z.int(sandboxInvalid).min(1, sandboxInvalid).max(1024, sandboxInvalid),
  timeoutMs: z.int(sandboxInvalid).min(100, sandboxInvalid).max(120000, sandboxInvalid),
  maxOutputBytes: z.int(sandboxInvalid).min(1, sandboxInvalid).max(262144, sandboxInvalid),
});
export const sandboxSettings = settings
  .extend({ hasCredential: z.boolean() })
  .openapi("SandboxSettings");
export const sandboxUpdate = z
  .object({
    mode: settings.shape.mode,
    endpoint: settings.shape.endpoint,
    cpuLimit: settings.shape.cpuLimit.optional(),
    memoryMb: settings.shape.memoryMb.optional(),
    diskMb: settings.shape.diskMb.optional(),
    timeoutMs: settings.shape.timeoutMs.optional(),
    maxOutputBytes: settings.shape.maxOutputBytes.optional(),
    credential: z
      .string()
      .trim()
      .min(1, sandboxInvalid)
      .max(4096, sandboxInvalid)
      .regex(/^[!-~]+$/, sandboxInvalid)
      .nullable()
      .optional(),
  })
  .strict()
  .openapi("SandboxUpdate");

export async function readConfig(db: Database) {
  const [config] = await db.select().from(table);
  return config ?? defaults;
}
export function publicSettings(config: typeof defaults) {
  return { ...settings.parse(config), hasCredential: !!config.credentialEncrypted };
}

function validateEndpoint(endpoint: string, options: SandboxOptions) {
  const url = URL.parse(endpoint);
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && isHostAllowlisted(url, options.sandboxAllowedHosts))
    )
  )
    throw DomainError.badRequest("errors.badRequest");
}
export async function saveSettings(
  runtime: ApiRuntime,
  options: SandboxOptions,
  { credential, ...input }: z.output<typeof sandboxUpdate>,
) {
  if (input.mode !== "disabled" || input.endpoint) {
    validateEndpoint(input.endpoint, options);
    if (input.mode !== "disabled")
      await resolveSafeNetworkTarget(input.endpoint, { allowedHosts: options.sandboxAllowedHosts });
  }
  const diff = await runtime.db.transaction(async (tx) => {
    await tx.insert(table).values(defaults).onConflictDoNothing();
    const [before] = await tx.select().from(table).for("update");
    if (!before) throw new Error("Missing sandbox settings");
    // A retained credential must never be sent to a different destination.
    if (
      before.credentialEncrypted &&
      before.endpoint !== input.endpoint &&
      credential === undefined
    )
      throw DomainError.badRequest("errors.badRequest");
    const credentialEncrypted =
      credential === undefined
        ? before.credentialEncrypted
        : credential === null
          ? null
          : encryptField(credential, runtime.fieldCryptoKeyRing, aad);
    const after = {
      mode: input.mode,
      endpoint: input.endpoint,
      cpuLimit: input.cpuLimit ?? defaults.cpuLimit,
      memoryMb: input.memoryMb ?? defaults.memoryMb,
      diskMb: input.diskMb ?? defaults.diskMb,
      timeoutMs: input.timeoutMs ?? defaults.timeoutMs,
      maxOutputBytes: input.maxOutputBytes ?? defaults.maxOutputBytes,
      credentialEncrypted,
    };
    await tx.update(table).set(after).where(eq(table.id, 1));
    return { before: publicSettings(before), after: publicSettings({ ...after, id: 1 }) };
  });
  recordAuditDiff({ ...diff, meta: { keyChanged: credential !== undefined } });
  return diff.after;
}
function decrypt(value: string, keys: FieldCryptoKeyRing) {
  return decryptField(value, keys, aad);
}
export async function* rotateSandboxCredential(
  db: Database,
  keys: FieldCryptoKeyRing,
  { dryRun }: { dryRun: boolean },
) {
  const result = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(table).for("update");
    const value = row?.credentialEncrypted;
    if (!value) return;
    const raw = decrypt(value, keys);
    const changed = Number(!isCurrentFieldCiphertext(value, keys));
    if (changed && !dryRun)
      await tx
        .update(table)
        .set({ credentialEncrypted: encryptField(raw, keys, aad) })
        .where(eq(table.id, 1));
    return {
      target: aad.table,
      scanned: 1,
      changed,
      unchanged: 1 - changed,
      complete: true,
      dryRun,
    };
  });
  if (result) yield result;
}

export async function connectSandbox(
  runtime: Pick<ApiRuntime, "db" | "fieldCryptoKeyRing">,
  options: SandboxOptions,
  signal: AbortSignal,
) {
  const unavailable = { ok: false, latencyMs: 0 };
  try {
    const config = await readConfig(runtime.db);
    const { mode, endpoint, ...caps } = settings.parse(config);
    if (mode === "disabled" || !endpoint) return unavailable;
    validateEndpoint(endpoint, options);
    const create = mode === "remote" ? createRemoteSandbox : createContainerGateway;
    const runner = options.sandboxRunner
      ? isolatedRunner(options.sandboxRunner)
      : create({
          endpoint,
          credential: config.credentialEncrypted
            ? decrypt(config.credentialEncrypted, runtime.fieldCryptoKeyRing)
            : undefined,
          fetch: createSafeNetworkFetch({ allowedHosts: options.sandboxAllowedHosts }),
        });
    const probe = await withTimeout(Math.min(5000, caps.timeoutMs), async (deadline) =>
      runner.probe?.(AbortSignal.any([signal, deadline])),
    );
    if (probe && !probe.ok) return { ...unavailable, latencyMs: probe.latencyMs };
    return {
      ok: true,
      runner,
      isCurrent: async () => isDeepStrictEqual(config, await readConfig(runtime.db)),
      limits: { ...caps, networkEnabled: false as const },
      latencyMs: probe?.latencyMs ?? 0,
    };
  } catch {
    // A broken optional gateway must not prevent the conversation from starting.
    return unavailable;
  }
}
