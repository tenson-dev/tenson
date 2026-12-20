import { randomUUID } from "node:crypto";

import { schema } from "@tenson/db";
import { and, eq, inArray } from "drizzle-orm";

import { redactChatText } from "../middleware";
import { candidates, hasFacts, stale, type Changes, type Model } from "./recall";
import type { MemoryStore } from "./store";

const facts = schema.agentMemories;

export async function reconcileMemory(store: MemoryStore, model: Model, message: string) {
  const revision = await store.prepare();
  // An older Agent Run must not move refreshed vectors back to its model.
  if ((await stale(store, model).limit(1)).length)
    throw new Error("Memory embedding model changed");
  const changes: Changes = new Map();
  const added = new Set<string>();
  for (const input of await model.extract(message)) {
    const intent = { ...input, text: redactChatText(input.text) };
    // An empty scope has nothing to forget. Avoid charging for a topic embedding.
    if (intent.kind === "forget" && !(await hasFacts(store, changes))) continue;
    const embedding = await model.embed(intent.text);
    // Contradictions can fall below the chat cutoff. Only the decision model
    // can confirm which of the nearest candidates the User meant to change.
    const hits = await candidates(store, model, embedding, intent.text, changes);
    if (intent.kind === "forget" && !hits.length) continue;
    if (intent.kind !== "forget" && hits.some((hit) => hit.text === intent.text)) continue;
    const { action, targets } = hits.length
      ? await model.decide(
          message,
          intent,
          hits.map((hit) => hit.text),
        )
      : { action: "ADD", targets: [] };

    // Model output can only select positions in this owner's candidate list.
    if ((action === "NONE" || action === "ADD") !== (targets.length === 0))
      throw new Error("Invalid memory operation");
    if (action === "NONE") continue;
    const ids = [...new Set(targets)].map((index) => {
      const hit = hits[index];
      if (!hit) throw new Error("Invalid memory target");
      return hit.id;
    });
    if (action === "DELETE") {
      if (intent.kind !== "forget") throw new Error("Invalid memory deletion");
      for (const id of ids) changes.set(id, null);
      continue;
    }
    if (intent.kind === "forget" || (action !== "ADD" && action !== "UPDATE"))
      throw new Error("Invalid memory operation");

    const id = ids[0] ?? randomUUID();
    if (action === "ADD") added.add(id);
    for (const duplicate of ids.slice(1)) changes.set(duplicate, null);
    // A corrected preference starts a new recency window under the same UUID.
    const now = new Date();
    changes.set(id, {
      ...store.owner,
      id,
      kind: intent.kind,
      text: intent.text,
      importance: intent.importance,
      embedding,
      embeddingModel: model.embeddingModel,
      createdAt: now,
      updatedAt: now,
    });
  }
  if (!changes.size) return;
  await store.commit(revision, async (tx) => {
    const removed: string[] = [];
    const inserted: (typeof facts.$inferInsert)[] = [];
    for (const [id, row] of changes) {
      if (!row) removed.push(id);
      else if (added.has(id)) inserted.push(row);
      else
        await tx
          .update(facts)
          .set(row)
          .where(and(store.filter, eq(facts.id, id)));
    }
    if (removed.length) await tx.delete(facts).where(and(store.filter, inArray(facts.id, removed)));
    if (inserted.length) await tx.insert(facts).values(inserted);
  });
}
