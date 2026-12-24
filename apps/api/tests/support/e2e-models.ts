import { setTimeout as delay } from "node:timers/promises";

import { createDb, createDbPool, schema } from "@tenson/db";

import { seedTestChatModel } from "./test-chat-model";
import { transcriptionEndpoint } from "./transcription-endpoint";

// Only the isolated browser database receives a test connection. The Worker
// sends audio to this local endpoint and chat runs through the injected fake adapter.
export async function startE2EModels(databaseUrl: string) {
  const name = "e2e-recording";
  const { host } = await transcriptionEndpoint(async (segment) => {
    if (segment.model !== name) throw new Error("Unexpected transcription model");
    // Keep a ten-segment run live long enough to reconnect in the browser.
    await delay(1_200);
    return { text: "E2E-AUDIO-VERIFIED" };
  });
  const modelId = crypto.randomUUID();
  const pool = createDbPool(databaseUrl, { max: 1 });
  try {
    const connectionId = await createDb(pool).transaction(async (tx) => {
      const id = await seedTestChatModel(tx, "http://" + host + "/v1");
      await tx.insert(schema.agentModels).values({
        id: modelId,
        connectionId: id,
        name,
        displayName: "",
        type: "asr",
        enabled: true,
      });
      return id;
    });
    return { host, transcription: { modelId, name, connectionId, connectionVersion: 1 } };
  } finally {
    await pool.end();
  }
}
