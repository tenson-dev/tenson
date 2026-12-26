import { randomUUID } from "node:crypto";

import { schema } from "@tenson/db";
import { and, asc, eq, inArray } from "drizzle-orm";

import { redactChatText } from "../execution/middleware";
import { MemoryError, memoryError, modelCall } from "./errors";
import type { MemoryPolicy } from "./index";
import { validVector } from "./models";
import { candidates, hasFacts, refreshEmbeddings, type Changes, type Model } from "./recall";
import type { MemoryStore } from "./store";

const facts = schema.agentMemories;

export async function reconcileMemory(
  store: MemoryStore,
  model: Model,
  message: string,
  signal?: AbortSignal,
  policy?: MemoryPolicy,
) {
  try {
    signal?.throwIfAborted();
    if (model.isCurrent && !(await store.db.transaction(model.isCurrent)))
      throw new MemoryError("reconcile", "model_changed");
    await store.prepare("reconcile");
    const maxExtract = policy?.maxExtractPerTurn ?? 5;
    const intents = (await modelCall("reconcile", () => model.extract(message, signal), signal))
      .slice(0, maxExtract)
      .map((input) => ({ ...input, text: redactChatText(input.text) }));
    const embeddings = new Map<string, number[]>();
    let dimensions: number | undefined;
    let revision = await store.prepare("reconcile");
    const selectedTargets = new Map<string, Awaited<ReturnType<typeof candidates>>[number]>();
    async function embedIntent(text: string) {
      const cached = embeddings.get(text);
      if (cached) return cached;
      const vector = await modelCall(
        "reconcile",
        () => model.embed(text, { signal, phase: "reconcile" }),
        signal,
      );
      if (!validVector(vector) || (dimensions !== undefined && dimensions !== vector.length))
        throw new MemoryError("reconcile", "dimension_mismatch");
      if (dimensions === undefined) {
        dimensions = vector.length;
        const refreshed = await refreshEmbeddings(store, model, vector, signal);
        if (refreshed !== revision) await verifyTargets();
        revision = refreshed;
      }
      embeddings.set(text, vector);
      return vector;
    }
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        await reconcileAttempt();
        return;
      } catch (cause) {
        if (!(cause instanceof MemoryError && cause.code === "conflict") || attempt >= 2)
          throw cause;
        revision = await store.prepare("reconcile");
        await verifyTargets();
        // Refresh query vectors on retry so a concurrent dimension change cannot
        // turn a successful reconciliation into a write in an outdated space.
        embeddings.clear();
        dimensions = undefined;
      }
    }
    async function verifyTargets() {
      // Retrying an UPDATE or DELETE against a changed or removed target could
      // overwrite a newer correction or recreate a deleted memory as an ADD.
      if (!selectedTargets.size) return;
      const rows = await store.db
        .select()
        .from(facts)
        .where(and(store.filter, inArray(facts.id, [...selectedTargets.keys()])));
      if (
        rows.length !== selectedTargets.size ||
        rows.some((row) => {
          const previous = selectedTargets.get(row.id)!;
          return (
            row.text !== previous.text ||
            row.kind !== previous.kind ||
            +new Date(row.updatedAt) !== +new Date(previous.updatedAt)
          );
        })
      )
        throw new MemoryError("reconcile", "conflict");
    }
    async function reconcileAttempt() {
      const changes: Changes = new Map();
      const added = new Set<string>();
      for (const intent of intents) {
        // An empty scope has nothing to forget. Avoid charging for a topic embedding.
        if (intent.kind === "forget" && !(await hasFacts(store, changes))) continue;
        const embedding = await embedIntent(intent.text);
        // Contradictions can fall below the chat cutoff. Only the decision model
        // can confirm which of the nearest candidates the User meant to change.
        const hits = await candidates(store, model, embedding, intent.text, changes);
        if (intent.kind === "forget" && !hits.length) continue;
        if (intent.kind !== "forget" && hits.some((hit) => hit.text === intent.text)) continue;
        const { action, targets } = hits.length
          ? await modelCall(
              "reconcile",
              () =>
                model.decide(
                  message,
                  intent,
                  hits.map((hit) => hit.text),
                  signal,
                ),
              signal,
            )
          : { action: "ADD", targets: [] };

        // Model output can only select positions in this owner's candidate list.
        if ((action === "NONE" || action === "ADD") !== (targets.length === 0))
          throw new MemoryError("reconcile", "invalid_model_output");
        if (action === "NONE") continue;
        const ids = [...new Set(targets)].map((index) => {
          const hit = hits[index];
          if (!hit) throw new MemoryError("reconcile", "invalid_model_output");
          if (!added.has(hit.id) && !selectedTargets.has(hit.id)) selectedTargets.set(hit.id, hit);
          return hit.id;
        });
        if (action === "DELETE") {
          if (intent.kind !== "forget") throw new MemoryError("reconcile", "invalid_model_output");
          for (const id of ids) changes.set(id, null);
          continue;
        }
        if (intent.kind === "forget" || (action !== "ADD" && action !== "UPDATE"))
          throw new MemoryError("reconcile", "invalid_model_output");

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
        signal?.throwIfAborted();
        if (model.isCurrent && !(await model.isCurrent(tx)))
          throw new MemoryError("reconcile", "model_changed");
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
        if (removed.length)
          await tx.delete(facts).where(and(store.filter, inArray(facts.id, removed)));
        if (inserted.length) await tx.insert(facts).values(inserted);
        const maxItems = policy?.maxItemsPerOwner ?? 0;
        if (maxItems > 0 && inserted.length) {
          const total = await tx.$count(facts, store.filter);
          if (total > maxItems) {
            const overflow = await tx
              .select({ id: facts.id })
              .from(facts)
              .where(store.filter)
              .orderBy(asc(facts.importance), asc(facts.updatedAt), asc(facts.id))
              .limit(total - maxItems);
            if (overflow.length) {
              await tx.delete(facts).where(
                and(
                  store.filter,
                  inArray(
                    facts.id,
                    overflow.map((row) => row.id),
                  ),
                ),
              );
            }
          }
        }
      });
    }
  } catch (cause) {
    throw memoryError("reconcile", cause, signal);
  }
}
