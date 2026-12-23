import { parseArgs } from "node:util";

import { createDb, createDbPool, FieldCryptoError } from "@tenson/db";
import { z } from "zod";

import { loadAndParseFieldRotationEnv } from "../env";
import { rotateMcpAuthHeaders } from "../modules/agent/mcp/service";
import { rotateModelCredentials } from "../modules/agent/models/credentials";
import { rotateObservabilityCredentials } from "../modules/agent/observability/config";
import { rotateSandboxCredential } from "../modules/agent/sandbox/config";
import { rotateUserPhones } from "../modules/users/rotate-phone";
import { rotateWebhookSecrets } from "../modules/webhooks/signing";

async function main() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean" },
      "batch-size": { type: "string" },
      "max-batches": { type: "string" },
      "after-id": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.info(
      "db:reencrypt [--dry-run] [--batch-size <1-1000>] [--max-batches <n>] [--after-id <cursor>]",
    );
    return;
  }

  const batchSize = z.coerce
    .number()
    .int()
    .min(1)
    .max(1_000)
    .default(200)
    .parse(values["batch-size"]);
  const maxBatches = z.coerce.number().int().positive().optional().parse(values["max-batches"]);
  const afterId = z.string().min(1).optional().parse(values["after-id"]);
  const { databaseUrl, dbPool, fieldCryptoKeyRing } = loadAndParseFieldRotationEnv();
  const pool = createDbPool(databaseUrl, dbPool);
  try {
    const options = {
      batchSize,
      maxBatches: maxBatches ?? Infinity,
      afterId,
      dryRun: values["dry-run"] ?? false,
    };
    const db = createDb(pool);
    // User IDs and connection IDs can both be UUIDs. A User checkpoint must
    // never exclude unrelated credentials from the first connection batch.
    const modelPrefix = "agent_model_connections:";
    const modelCursor = afterId?.startsWith(modelPrefix)
      ? z.uuid().parse(afterId.slice(modelPrefix.length))
      : undefined;
    if (!modelCursor) {
      for (const rotate of [rotateUserPhones, rotateWebhookSecrets, rotateMcpAuthHeaders]) {
        let complete = true;
        let started = false;
        for await (const progress of rotate(db, fieldCryptoKeyRing, options)) {
          complete = progress.complete;
          if (!started && "target" in progress && !progress.scanned) continue;
          console.info(JSON.stringify(progress));
          started = true;
        }
        if (!complete) return;
      }
    }
    for await (const progress of rotateSandboxCredential(db, fieldCryptoKeyRing, options))
      console.info(JSON.stringify(progress));
    for await (const progress of rotateObservabilityCredentials(db, fieldCryptoKeyRing, options))
      console.info(JSON.stringify(progress));
    for await (const progress of rotateModelCredentials(db, fieldCryptoKeyRing, {
      ...options,
      afterId: modelCursor,
    })) {
      console.info(JSON.stringify({ ...progress, afterId: modelPrefix + progress.afterId }));
    }
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  // Database errors can include SQL bind values. Keep ciphertext and index values out of the logs.
  const message =
    error instanceof FieldCryptoError || error instanceof z.ZodError
      ? error.message
      : "Field rotation failed. Check the database connection, environment configuration and CLI flags.";
  console.error(message);
  process.exitCode = 1;
}
