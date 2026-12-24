import { type DbClient, schema } from "@tenson/db";

// A fake adapter handles inference, but the same readiness checks as production
// run before scheduling an Automation or displaying the chat composer.
export async function seedTestChatModel(db: DbClient, baseUrl = "https://chat.example.test/v1") {
  const connectionId = crypto.randomUUID();
  const modelId = crypto.randomUUID();
  await db.insert(schema.agentModelConnections).values({
    id: connectionId,
    name: connectionId,
    provider: "custom",
    baseUrl,
    accountId: "",
    gatewayId: "",
  });
  await db.insert(schema.agentModels).values({
    id: modelId,
    connectionId,
    name: "test-chat",
    displayName: "",
    type: "llm",
    enabled: true,
    supportsVision: true,
  });
  await db
    .insert(schema.agentModelAssignments)
    .values({ slot: "chat", modelId, api: "responses" })
    .onConflictDoNothing({ target: schema.agentModelAssignments.slot });
  return connectionId;
}
