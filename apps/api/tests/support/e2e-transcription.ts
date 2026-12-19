import { setTimeout as delay } from "node:timers/promises";

import { createDb, createDbPool, schema } from "@workspace/db";

import { transcriptionEndpoint } from "./transcription-endpoint";

// Only an isolated browser fixture gets this connection. It exercises the
// production Worker transport without changing any Model Assignment.
export async function startE2ETranscription(databaseUrl: string) {
  const name = "e2e-recording";
  const { host } = await transcriptionEndpoint(async (segment) => {
    if (segment.model !== name) throw new Error("Unexpected transcription model");
    // Keep a ten-segment run live long enough to reconnect in the browser.
    await delay(1_200);
    return { text: "E2E-AUDIO-VERIFIED" };
  });
  const connectionId = crypto.randomUUID();
  const modelId = crypto.randomUUID();
  const pool = createDbPool(databaseUrl, { max: 1 });
  try {
    await createDb(pool).transaction(async (tx) => {
      await tx.insert(schema.agentModelConnections).values({
        id: connectionId,
        name: connectionId,
        provider: "custom",
        baseUrl: "http://" + host + "/v1",
        accountId: "",
        gatewayId: "",
      });
      await tx
        .insert(schema.agentModels)
        .values({ id: modelId, connectionId, name, displayName: "", type: "asr", enabled: true });
    });
  } finally {
    await pool.end();
  }
  return { host, transcription: { modelId, name, connectionId, connectionVersion: 1 } };
}
