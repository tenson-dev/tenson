import { randomUUID } from "node:crypto";

import type { MetadataStore } from "@tanstack/ai-persistence";
import { type Database, schema } from "@tenson/db";
import { and, eq } from "drizzle-orm";

const rows = schema.agentMessages;
const target = [rows.namespace, rows.key];

// All auxiliary stores use owner-scoped JSON checkpoints. A new revision on every
// write also fences stale readers after delete/re-create (the ABA case).
export function checkpoints<T>(db: Database, scope: string, collection: string, threadId?: string) {
  const namespace = JSON.stringify([scope, collection]);
  const matches = (key: string) => and(eq(rows.namespace, namespace), eq(rows.key, key));
  async function versioned(key: string) {
    const [row] = await db
      .select({ value: rows.value, revision: rows.revision })
      .from(rows)
      .where(matches(key));
    return row ? { value: row.value as T, revision: row.revision } : null;
  }
  async function setIf(key: string, value: T, expected: string | null) {
    const revision = randomUUID();
    const write =
      expected === null
        ? db.insert(rows).values({ namespace, key, value, revision }).onConflictDoNothing()
        : db
            .update(rows)
            .set({ value, revision })
            .where(and(matches(key), eq(rows.revision, expected)));
    const result = await write.returning();
    return result.length
      ? ({ ok: true, revision } as const)
      : ({ ok: false, reason: "conflict" } as const);
  }
  return {
    versioned,
    setIf,
    async get(key: string) {
      return (await versioned(key))?.value ?? null;
    },
    async delete(key: string) {
      await db.delete(rows).where(matches(key));
    },
    async set(key: string, value: T) {
      const set = { value, revision: randomUUID() };
      await db
        .insert(rows)
        .values({ namespace, key, threadId, ...set })
        .onConflictDoUpdate({ target, set });
    },
    async all() {
      const records = await db
        .select({ value: rows.value })
        .from(rows)
        .where(eq(rows.namespace, namespace));
      return records.map((row) => row.value as T);
    },
    // The operation may be retried. Keep external effects outside this callback.
    async change<R>(key: string, apply: (current: T | null) => { value: T; result: R }) {
      for (let attempt = 0; attempt < 64; attempt++) {
        const row = await versioned(key);
        const { value, result } = apply(row?.value ?? null);
        if ((await setIf(key, value, row?.revision ?? null)).ok) return result;
      }
      throw new Error("Checkpoint contention");
    },
  };
}

export function metadataStore(db: Database, scope: string): MetadataStore {
  const bucket = (name: string) => checkpoints<unknown>(db, scope, `metadata:${name}`);
  return {
    getVersioned: (name, key) => bucket(name).versioned(key),
    get: (name, key) => bucket(name).get(key),
    delete: (name, key) => bucket(name).delete(key),
    set: (name, key, value) => bucket(name).set(key, value),
    setIf: (name, key, value, expected) => bucket(name).setIf(key, value, expected),
  };
}
