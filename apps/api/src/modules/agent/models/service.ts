import { randomUUID } from "node:crypto";

import { type DatabaseTransaction, schema } from "@tenson/db";
import { modelProtocols, resolveModelProtocol } from "@tenson/shared";
import { and, eq, inArray, isNotNull, ne, notExists, sql } from "drizzle-orm";

import { DomainError, extractPgConstraintName } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { recordAuditDiff } from "../../../middlewares/audit";
import { retireConnectionHandles } from "../attachments/provider/handles";
import { invalidateEmbeddingIndexes } from "../knowledge/indexing/index-state";
import { assertModelConnection, type RemoteConnection } from "./connection";
import { encryptCredential } from "./credentials";
import type { DebugBody, StreamDebugBody } from "./debug/schema";
import { debugModel } from "./debug/service";
import { isModelTypeSupported, providers, directorySource } from "./providers/catalog";
import { discoverModels } from "./providers/discovery";
import { probeModel } from "./providers/probe";
import { assignmentEfforts } from "./reasoning";
import { clientOptions } from "./runtime";
import { assertModelChangeAllowed, supportsScene } from "./scenes";
import type {
  ModelEfforts,
  AgentModelBody,
  AgentModelBatchBody,
  AgentModelConnectionBody,
  AgentModelDiscoveryBody,
} from "./schema";
import { modelTarget, registeredDebugTarget } from "./target";

const {
  agentModels: models,
  agentModelConnections: connections,
  agentModelAssignments: assignments,
} = schema;
const publicConnection = {
  id: connections.id,
  name: connections.name,
  provider: connections.provider,
  baseUrl: connections.baseUrl,
  accountId: connections.accountId,
  gatewayId: connections.gatewayId,
  hasApiKey: sql<boolean>`${connections.apiKeyEncrypted} is not null`,
};

function connectionWriteError(error: unknown): never {
  if (extractPgConstraintName(error) === "agent_model_connections_name_unique") {
    throw DomainError.conflict("errors.agentModelConnectionExists");
  }
  throw error;
}

function assertType(provider: string, type: AgentModelBody["type"], name?: string) {
  if (!isModelTypeSupported(provider, type, name)) {
    throw DomainError.badRequest("errors.agentModelTypeUnsupported");
  }
}

function assertCredential({ provider, apiKey }: RemoteConnection) {
  if (provider !== "custom" && provider !== "ollama" && !apiKey) {
    throw DomainError.badRequest("errors.agentModelCredentialRequired");
  }
}

// Lock both ends in a stable order. A concurrent rebind or last-reference deletion
// must finish before another writer checks whether the credential can be released.
async function lockConnections(tx: DatabaseTransaction, ids: string[]) {
  return tx
    .select(publicConnection)
    .from(connections)
    .where(inArray(connections.id, ids))
    .orderBy(connections.id)
    .for("update");
}

async function releaseUnusedConnection(tx: DatabaseTransaction, id: string) {
  const references = tx.select({ id: models.id }).from(models).where(eq(models.connectionId, id));
  const [retired] = await tx
    .delete(connections)
    .where(and(eq(connections.id, id), notExists(references)))
    .returning({ id: connections.id });
  if (retired) await retireConnectionHandles(tx, id);
}

export function createAgentModelService({
  db,
  fieldCryptoKeyRing,
  modelAccess,
}: Pick<ApiRuntime, "db" | "fieldCryptoKeyRing" | "modelAccess">) {
  const { localEndpoint, hostsFor, remote } = modelAccess;
  async function validateEndpoint(connection: AgentModelConnectionBody) {
    try {
      await assertModelConnection(connection, hostsFor(connection));
    } catch {
      throw DomainError.badRequest("errors.agentModelConnectionInvalid");
    }
  }

  async function write(body: AgentModelBody | AgentModelBatchBody, id?: string) {
    const { type, enabled } = body;
    const items =
      "items" in body
        ? body.items
        : [
            {
              name: body.name,
              displayName: body.displayName,
              supportsVision: body.supportsVision,
              contextWindow: body.contextWindow ?? null,
              inputPricePerMillion: body.inputPricePerMillion ?? null,
              outputPricePerMillion: body.outputPricePerMillion ?? null,
              reasoningEfforts: body.reasoningEfforts?.length ? body.reasoningEfforts : null,
            },
          ];
    function validateTypesAndProtocol(provider: string) {
      for (const item of items) assertType(provider, type, item.name);
      if (type === "llm" && body.api != null && !modelProtocols(provider).includes(body.api)) {
        throw DomainError.badRequest("errors.agentModelProtocolUnsupported");
      }
    }
    if ("connection" in body) {
      validateTypesAndProtocol(body.connection.provider);
      assertCredential(body.connection);
      // DNS resolution precedes the transaction so unavailable gateways never hold database locks.
      await validateEndpoint(body.connection);
    }
    const { before, after } = await db.transaction(async (tx) => {
      const [before] = id
        ? await tx.select().from(models).where(eq(models.id, id)).for("update")
        : [];
      if (id && !before) throw DomainError.notFound("errors.agentModelNotFound");
      const connectionId = "connectionId" in body ? body.connectionId : randomUUID();
      const ids = before ? [before.connectionId] : [];
      if ("connectionId" in body) ids.push(connectionId);
      const locked = ids.length ? await lockConnections(tx, ids) : [];
      if ("connection" in body) {
        const { apiKey, ...fields } = body.connection;
        await tx
          .insert(connections)
          .values({
            id: connectionId,
            ...fields,
            apiKeyEncrypted: apiKey
              ? encryptCredential(apiKey, connectionId, fieldCryptoKeyRing)
              : null,
          })
          .catch(connectionWriteError);
      } else {
        const target = locked.find((row) => row.id === connectionId);
        if (!target) throw DomainError.notFound("errors.agentModelConnectionNotFound");
        validateTypesAndProtocol(target.provider);
        // Discovery is a snapshot. Serialize additions on the shared connection and
        // reject a stale selection before inserting any of its other models.
        if ("items" in body || target.provider === "ollama") {
          const [existing] = await tx
            .select({ id: models.id })
            .from(models)
            .where(
              and(
                eq(models.connectionId, connectionId),
                id ? ne(models.id, id) : undefined,
                eq(models.type, type),
                inArray(
                  models.name,
                  items.map((item) => item.name),
                ),
              ),
            )
            .limit(1);
          if (existing) throw DomainError.conflict("errors.agentModelAlreadyAdded");
        }
      }
      const provider =
        "connection" in body
          ? body.connection.provider
          : locked.find((row) => row.id === connectionId)!.provider;
      const resolvedApi =
        type === "llm"
          ? body.api !== undefined
            ? body.api === null
              ? null
              : resolveModelProtocol(provider, body.api)
            : before?.api
              ? resolveModelProtocol(provider, before.api)
              : null
          : null;
      if (before) {
        const { name } = items[0]!;
        const nextEfforts = "items" in body ? null : (body.reasoningEfforts ?? null);
        if (!enabled || before.type !== type || !supportsScene(provider, type, name)) {
          await assertModelChangeAllowed(tx, before.id);
        } else if (
          name !== before.name ||
          connectionId !== before.connectionId ||
          resolvedApi !== before.api ||
          JSON.stringify(nextEfforts) !== JSON.stringify(before.reasoningEfforts ?? null)
        ) {
          await assertModelChangeAllowed(tx, before.id, {
            provider,
            name,
            api: resolvedApi,
            reasoningEfforts: nextEfforts,
          });
        }
        await invalidateEmbeddingIndexes(tx, { kind: "model", before, name, connectionId });
      }
      const values = items.map((item) => ({
        ...item,
        api: resolvedApi,
        enabled,
        type,
        connectionId,
      }));
      const after = before
        ? await tx.update(models).set(values[0]!).where(eq(models.id, before.id)).returning()
        : await tx
            .insert(models)
            .values(values.map((row) => ({ ...row, id: randomUUID() })))
            .returning();
      if (before && resolvedApi && resolvedApi !== before.api) {
        await tx
          .update(assignments)
          .set({ api: resolvedApi })
          .where(and(eq(assignments.modelId, before.id), isNotNull(assignments.api)));
      }
      if (before && before.connectionId !== connectionId) {
        await releaseUnusedConnection(tx, before.connectionId);
      }
      return { before: before ?? null, after };
    });
    if ("items" in body) {
      recordAuditDiff({
        meta: {
          operation: "batch",
          connectionId: after[0]!.connectionId,
          type,
          enabled,
          ids: after.map((item) => item.id),
        },
      });
    } else {
      recordAuditDiff({ before, after: after[0] });
    }
    return after;
  }

  // Read the complete destination and ciphertext from the same row. Reusing a
  // connection never allows the caller to change the target of the credential.
  async function resolveConnection(body: AgentModelDiscoveryBody) {
    if ("connection" in body) return body.connection;
    const [connection] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, body.connectionId));
    if (!connection) throw DomainError.notFound("errors.agentModelConnectionNotFound");
    return connection;
  }

  async function savedModel(id: string) {
    // One snapshot binds the saved model ID to its destination and credential throughout the call.
    const [row] = await db
      .select({ model: models, connection: connections })
      .from(models)
      .innerJoin(connections, eq(connections.id, models.connectionId))
      .where(eq(models.id, id));
    if (!row) throw DomainError.notFound("errors.agentModelNotFound");
    return row;
  }
  return {
    async list() {
      // One snapshot keeps connection usage accurate during concurrent edits without selecting ciphertext.
      const rows = await db
        .select({ model: models, connection: publicConnection })
        .from(models)
        .innerJoin(connections, eq(connections.id, models.connectionId))
        .orderBy(models.displayName, models.name, models.id);
      const items = rows.map(({ model }) => model);
      const byId = new Map(rows.map(({ connection }) => [connection.id, connection]));
      const reasoningEfforts: Record<string, ModelEfforts> = {};
      for (const model of items) {
        const { provider } = byId.get(model.connectionId)!;
        if (model.type !== "llm") continue;
        const efforts = assignmentEfforts(provider, model.name, model.reasoningEfforts);
        if (efforts) reasoningEfforts[model.id] = efforts;
      }
      return {
        items,
        reasoningEfforts,
        connections: Array.from(byId.values(), (item) =>
          item.provider === "ollama"
            ? {
                ...item,
                baseUrl: remote(item, false).baseUrl,
                hasApiKey: false,
              }
            : item,
        ),
        providers: providers.map((item) =>
          item.id === "ollama" ? { ...item, baseUrl: localEndpoint } : item,
        ),
      };
    },

    async save(body: AgentModelBody, id?: string) {
      const [model] = await write(body, id);
      return model!;
    },

    async addBatch(body: AgentModelBatchBody) {
      return { items: await write(body) };
    },

    async discover(body: AgentModelDiscoveryBody, signal: AbortSignal) {
      const connection = await resolveConnection(body);
      const { provider } = connection;
      const { type } = body;
      assertType(provider, type);
      const useKey = directorySource(provider) !== "public";
      if ("connection" in body && useKey) assertCredential(body.connection);
      const meta = {
        operation: "discover",
        provider,
        type,
        connectionId: "connectionId" in body ? body.connectionId : null,
      };
      try {
        const target = remote(connection, useKey);
        const result = await discoverModels(target, type, hostsFor(target), signal);
        recordAuditDiff({ meta: { ...meta, ok: true, count: result.items.length } });
        return result;
      } catch {
        recordAuditDiff({ meta: { ...meta, ok: false } });
        throw DomainError.badRequest("errors.agentModelDiscoveryFailed");
      }
    },

    async remove(id: string) {
      const before = await db.transaction(async (tx) => {
        const [deleted] = await tx.select().from(models).where(eq(models.id, id)).for("update");
        if (!deleted) throw DomainError.notFound("errors.agentModelNotFound");
        await assertModelChangeAllowed(tx, id);
        await tx.delete(models).where(eq(models.id, id));
        await lockConnections(tx, [deleted.connectionId]);
        await releaseUnusedConnection(tx, deleted.connectionId);
        return deleted;
      });
      recordAuditDiff({ before, after: null });
    },

    async updateConnection(id: string, body: AgentModelConnectionBody) {
      await validateEndpoint(body);
      const { apiKey, name, baseUrl, accountId, gatewayId } = body;
      const { before, after } = await db.transaction(async (tx) => {
        const [before] = await lockConnections(tx, [id]);
        if (!before) throw DomainError.notFound("errors.agentModelConnectionNotFound");
        if (body.provider !== before.provider) {
          throw DomainError.badRequest("errors.agentModelProviderLocked");
        }
        // Cloudflare selects the account by URL and the gateway by header.
        // Changing either one redirects the credential even on the same host.
        const targetChanged =
          before.baseUrl !== baseUrl ||
          before.accountId !== accountId ||
          before.gatewayId !== gatewayId;
        if (targetChanged && before.hasApiKey && !apiKey) {
          throw DomainError.badRequest("errors.agentModelCredentialReplace");
        }
        const [after] = await tx
          .update(connections)
          .set({
            name,
            baseUrl,
            accountId,
            gatewayId,
            // A display-name edit must not invalidate a run pinned to this connection.
            accessVersion:
              targetChanged || apiKey ? sql`${connections.accessVersion} + 1` : undefined,
            apiKeyEncrypted: apiKey ? encryptCredential(apiKey, id, fieldCryptoKeyRing) : undefined,
          })
          .where(eq(connections.id, id))
          .returning(publicConnection)
          .catch(connectionWriteError);
        await invalidateEmbeddingIndexes(tx, {
          kind: "connection",
          connectionId: id,
          targetChanged,
        });
        if (targetChanged || apiKey) await retireConnectionHandles(tx, id);
        return { before, after };
      });
      recordAuditDiff({ before, after, meta: { keyReplaced: !!apiKey } });
      return after;
    },

    async prepareDebugStream(id: string, body: StreamDebugBody) {
      const { model, connection } = await savedModel(id);
      const { name, type, connectionId } = model;
      const { provider } = connection;
      if (type !== "llm") throw DomainError.badRequest("errors.agentModelTypeUnsupported");
      const api =
        body.api ??
        model.api ??
        (provider === "anthropic" || provider === "gemini" ? provider : "chat-completions");
      if (!modelProtocols(provider).includes(api))
        throw DomainError.badRequest("errors.agentModelProtocolUnsupported");
      const reasoningEffort = body.reasoningEffort ?? null;
      if (
        reasoningEffort &&
        !assignmentEfforts(provider, name, model.reasoningEfforts)?.[api]?.includes(reasoningEffort)
      )
        throw DomainError.badRequest("errors.agentModelEffortUnsupported");
      const target = remote(connection);
      const snapshot = modelTarget({ assignment: { modelId: id }, name, connection });
      const options = {
        ...clientOptions(
          target,
          hostsFor(target),
          async () => {
            const [current] = await registeredDebugTarget(db, snapshot);
            if (!current) throw new Error("Model connection changed");
          },
          api,
        ),
        model: name,
        api,
        reasoningEffort,
      };
      recordAuditDiff({ meta: { operation: "debugStream", id, connectionId, type, api } });
      // The SDK receives a placeholder. Only the stream redactor needs the actual credential.
      return { options, provider, apiKey: target.apiKey };
    },

    async debug(id: string, body: DebugBody, signal: AbortSignal) {
      const row = await savedModel(id);
      const { name, type, supportsVision, connectionId } = row.model;
      if (
        body.type !== type ||
        (body.type === "llm" && body.image && !supportsVision) ||
        (body.type === "embedding" && body.image && row.connection.provider !== "ark")
      )
        throw DomainError.badRequest("errors.agentModelTypeUnsupported");
      if (
        body.type === "llm" &&
        body.reasoningEffort &&
        !assignmentEfforts(
          row.connection.provider,
          name,
          row.model.reasoningEfforts,
        )?.debug?.includes(body.reasoningEffort)
      ) {
        throw DomainError.badRequest("errors.agentModelEffortUnsupported");
      }
      const target = remote(row.connection);
      assertType(target.provider, type, name);
      const result = await debugModel({ ...target, name }, body, hostsFor(target), signal);
      recordAuditDiff({ meta: { operation: "debug", id, connectionId, type, ok: result.ok } });
      return result;
    },

    async test(body: AgentModelBody, signal: AbortSignal) {
      const connection = await resolveConnection(body);
      const { provider } = connection;
      const { name, type, supportsVision } = body;
      assertType(provider, type, name);
      if ("connection" in body) assertCredential(body.connection);
      const meta = {
        provider,
        name,
        type,
        connectionId: "connectionId" in body ? body.connectionId : null,
      };
      try {
        const target = remote(connection);
        await probeModel({ ...target, name, type, supportsVision }, hostsFor(target), signal);
      } catch {
        // A provider may echo the authorization header in its response or exception.
        recordAuditDiff({ meta: { ...meta, ok: false } });
        throw DomainError.badRequest("errors.agentModelProbeFailed");
      }
      recordAuditDiff({ meta: { ...meta, ok: true } });
    },
  };
}
