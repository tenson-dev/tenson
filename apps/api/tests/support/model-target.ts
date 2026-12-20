import { randomUUID } from "node:crypto";

import { type Database, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { eq } from "drizzle-orm";

import { encryptCredential } from "../../src/modules/agent/models/credentials";

// Keep the previous connection live so the only invalidated part of the
// selected target is its association with this Agent Model.
export async function moveModel(
  { db, fieldCryptoKeyRing }: { db: Database; fieldCryptoKeyRing: FieldCryptoKeyRing },
  modelId: string,
) {
  const { agentModels: models, agentModelConnections: connections } = schema;
  const [row] = await db
    .select({ model: models, connection: connections })
    .from(models)
    .innerJoin(connections, eq(models.connectionId, connections.id))
    .where(eq(models.id, modelId));
  const { model, connection } = row!;
  const connectionId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(models).values({ ...model, id: randomUUID(), name: model.name + "-other" });
    await tx.insert(connections).values({
      ...connection,
      id: connectionId,
      name: connection.name + "-next",
      apiKeyEncrypted: encryptCredential("new-test-key", connectionId, fieldCryptoKeyRing),
    });
    await tx.update(models).set({ connectionId }).where(eq(models.id, modelId));
  });
  return connection.id;
}
