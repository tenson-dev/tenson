import { createHash } from "node:crypto";

import { type Database, type DatabaseTransaction, schema } from "@tenson/db";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";

import type { AgentAuthContext } from "../registry";
import { MemoryError, type MemoryPhase } from "./errors";
import { validVector } from "./models";

const { agentMemories: facts, agentMemoryOwners: owners } = schema;
export type Owner = Pick<AgentAuthContext, "userId" | "tenantId" | "apiKeyId" | "impersonatedBy">;
export type StoreOptions = {
  db: Database;
  client?: Redis;
  prefix?: string;
  onError: (cause: unknown) => void;
};

const legacyFact = z.object({
  id: z.uuid(),
  scope: z.object({ threadId: z.string(), userId: z.string(), tenantId: z.string().optional() }),
  kind: z.enum(["fact", "preference"]),
  text: z.string(),
  importance: z.number().optional(),
  embedding: z.array(z.number()).nullish(),
  // Facts from before Model Assignments have no known vector space.
  embeddingModel: z.string().default(""),
  createdAt: z.number(),
  updatedAt: z.number().optional(),
});

export function memoryStore(
  { db, client, prefix = "", onError }: StoreOptions,
  { tenantId, userId, apiKeyId }: Owner,
) {
  // Keep the original tuple (including JSON nulls) for existing Redis hashes.
  const threadId = createHash("sha256")
    .update(JSON.stringify([tenantId, userId, apiKeyId]))
    .digest("hex");
  const scope = { threadId, userId, tenantId };
  const owner = { tenantId: tenantId ?? "", userId, apiKeyId: apiKeyId ?? "" };
  function belongsTo(table: typeof owners | typeof facts) {
    return and(
      eq(table.tenantId, owner.tenantId),
      eq(table.userId, userId),
      eq(table.apiKeyId, owner.apiKeyId),
    )!;
  }
  const filter = belongsTo(facts);
  const state = belongsTo(owners);
  const nextRevision = sql`${owners.revision} + 1`;

  async function requireActiveKey(tx: DatabaseTransaction, phase: MemoryPhase = "recall") {
    if (!apiKeyId) return;
    const keys = schema.sysApiKeys;
    // User status changes lock the User before revoking its API Keys. Take the
    // same lock order before inserts that reference that User.
    await tx
      .select({ id: schema.sysUsers.id })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, userId))
      .for("key share");
    // Serialize owner creation and writes with revocation, including delayed saves.
    const [key] = await tx
      .select({ id: keys.id })
      .from(keys)
      .where(and(eq(keys.id, apiKeyId), eq(keys.userId, userId), isNull(keys.revokedAt)))
      .for("share");
    if (!key) throw new MemoryError(phase, "conflict");
  }

  async function prepare(phase: MemoryPhase = "recall") {
    const [current] = await db.select().from(owners).where(state);
    if (current && (!client || current.legacyImported)) return current.revision;

    const key = prefix + threadId;
    const entries = client ? Object.entries(await client.hgetall(key)) : [];
    const revision = await db.transaction(async (tx) => {
      await requireActiveKey(tx, phase);
      await tx.insert(owners).values(owner).onConflictDoNothing();
      const [locked] = await tx.select().from(owners).where(state).for("update");
      // Another request may have imported and deleted a fact since HGETALL.
      if (!client || locked!.legacyImported) return locked!.revision;
      const rows = entries.map(([id, value]) => {
        const fact = legacyFact.parse(JSON.parse(value));
        if (
          id !== fact.id ||
          fact.scope.threadId !== threadId ||
          fact.scope.userId !== userId ||
          fact.scope.tenantId !== tenantId
        )
          throw new Error("Invalid Agent Memory scope");
        return {
          ...owner,
          id,
          kind: fact.kind,
          text: fact.text,
          importance: fact.importance,
          embedding: fact.embedding && validVector(fact.embedding) ? fact.embedding : null,
          embeddingModel: fact.embeddingModel,
          createdAt: new Date(fact.createdAt),
          updatedAt: new Date(fact.updatedAt ?? fact.createdAt),
        };
      });
      // Bound the number of SQL parameters without imposing a retention limit.
      for (let i = 0; i < rows.length; i += 1000) {
        await tx
          .insert(facts)
          .values(rows.slice(i, i + 1000))
          .onConflictDoNothing({ target: facts.id });
      }
      await tx.update(owners).set({ legacyImported: true, revision: nextRevision }).where(state);
      return locked!.revision + 1n;
    });
    // Only clean up after commit. The durable marker also covers a crash before DEL.
    if (client && entries.length)
      await client.del(key).catch(() => onError(new MemoryError(phase, "store_error")));
    return revision;
  }

  // Model calls run outside transactions. Claim the version before applying any
  // part of a turn, including additions for an owner with no remaining facts.
  async function commit(
    revision: bigint,
    apply: (tx: DatabaseTransaction) => Promise<void>,
    phase: "reembed" | "reconcile" = "reconcile",
  ) {
    await db.transaction(async (tx) => {
      await requireActiveKey(tx, phase);
      const claimed = await tx
        .update(owners)
        .set({ revision: nextRevision })
        .where(and(state, eq(owners.revision, revision)))
        .returning({ revision: owners.revision });
      if (!claimed.length) throw new MemoryError(phase, "conflict");
      await apply(tx);
    });
  }

  return {
    db,
    scope,
    owner,
    filter,
    prepare,
    commit,
    async list() {
      await prepare();
      return db
        .select({ id: facts.id, text: facts.text })
        .from(facts)
        .where(filter)
        .orderBy(desc(facts.createdAt), facts.id);
    },
    async delete(id: string) {
      await prepare();
      return db.transaction(async (tx) => {
        await tx.select({ revision: owners.revision }).from(owners).where(state).for("update");
        const removed = await tx
          .delete(facts)
          .where(and(filter, eq(facts.id, id)))
          .returning({ id: facts.id });
        if (!removed.length) return false;
        await tx.update(owners).set({ revision: nextRevision }).where(state);
        return true;
      });
    },
  };
}

export type MemoryStore = ReturnType<typeof memoryStore>;

// API Key rows are locked by the revocation transaction before memory owner rows.
export async function deleteApiKeyMemories(
  tx: DatabaseTransaction,
  userId: string,
  apiKeyIds: string[],
) {
  const ids = apiKeyIds.filter(Boolean);
  if (!ids.length) return;
  await tx.delete(owners).where(and(eq(owners.userId, userId), inArray(owners.apiKeyId, ids)));
  await tx.delete(facts).where(and(eq(facts.userId, userId), inArray(facts.apiKeyId, ids)));
}
