import type { AttachmentInputs } from "@tenson/agent/server";
import { type DatabaseTransaction, type DbSelectable, schema } from "@tenson/db";
import { and, eq } from "drizzle-orm";

const { agentModels: models, agentModelConnections: connections } = schema;
export function modelTarget({
  assignment,
  name,
  connection,
}: {
  assignment: Pick<typeof schema.agentModelAssignments.$inferSelect, "modelId">;
  name: string;
  connection: Pick<typeof connections.$inferSelect, "id" | "accessVersion">;
}) {
  return {
    modelId: assignment.modelId,
    name,
    connectionId: connection.id,
    connectionVersion: connection.accessVersion,
  };
}

type Target = ReturnType<typeof modelTarget> | typeof schema.agentAttachmentTranscripts;
type ModelType = (typeof models.$inferSelect)["type"];

// Reassignment only changes future runs. The selected model must still belong
// to this connection, even when another connection has the same access version.
function registeredModel(target: Target, type: ModelType) {
  return and(
    eq(models.id, target.modelId),
    eq(models.type, type),
    eq(models.name, target.name),
    eq(models.connectionId, target.connectionId),
  );
}

function selectedModel(target: Target, type: ModelType) {
  return and(registeredModel(target, type), eq(models.enabled, true));
}

function selectedConnection(target: Target) {
  return and(
    eq(connections.id, target.connectionId),
    eq(connections.accessVersion, target.connectionVersion),
  );
}

// Catalog tests can run before the model is enabled for Agent Runs.
export function registeredDebugTarget(db: DbSelectable, target: ReturnType<typeof modelTarget>) {
  return db
    .select({ id: models.id })
    .from(models)
    .innerJoin(connections, eq(models.connectionId, connections.id))
    .where(and(registeredModel(target, "llm"), selectedConnection(target)));
}

export function activeModelTarget(db: DbSelectable, target: Target, type: ModelType) {
  return db
    .select({ id: models.id })
    .from(models)
    .innerJoin(connections, eq(models.connectionId, connections.id))
    .where(and(selectedModel(target, type), selectedConnection(target)));
}

export async function lockTranscriptionTarget(
  tx: DatabaseTransaction,
  target: NonNullable<AttachmentInputs["transcription"]>,
) {
  const [row] = await tx
    .select({ connection: connections })
    .from(models)
    .innerJoin(connections, eq(models.connectionId, connections.id))
    .where(and(selectedModel(target, "asr"), selectedConnection(target)))
    .for("share");
  return row?.connection;
}

export async function lockPdfTarget(
  tx: DatabaseTransaction,
  target: Extract<AttachmentInputs["pdf"], { transport: "file" }>,
) {
  // Follow the model editor's lock order before claiming a remote file.
  const [model] = await tx
    .select({ id: models.id })
    .from(models)
    .where(and(selectedModel(target, "llm"), eq(models.supportsVision, true)))
    .for("share");
  if (!model) return;
  const [connection] = await tx
    .select()
    .from(connections)
    .where(and(selectedConnection(target), eq(connections.provider, "openai")))
    .for("share");
  return connection;
}
