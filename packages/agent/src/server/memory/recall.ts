import { schema } from "@tenson/db";
import { and, eq, isNull, ne, notInArray, or, sql } from "drizzle-orm";

import type { MemoryModels } from "./models";
import type { MemoryStore } from "./store";

const facts = schema.agentMemories;
type Fact = typeof facts.$inferSelect;
type Hit = Pick<Fact, "id" | "text" | "kind">;
export type Changes = Map<string, Fact | null>;
export type Model = ReturnType<MemoryModels>;

export function stale(store: MemoryStore, model: Model) {
  return store.db
    .select({ id: facts.id, text: facts.text })
    .from(facts)
    .where(
      and(
        store.filter,
        or(ne(facts.embeddingModel, model.embeddingModel), isNull(facts.embedding)),
      ),
    );
}

export async function hasFacts(store: MemoryStore, changes: Changes = new Map()) {
  if ([...changes.values()].some((row) => row !== null)) return true;
  const [row] = await store.db
    .select({ id: facts.id })
    .from(facts)
    .where(and(store.filter, notInArray(facts.id, [...changes.keys()])))
    .limit(1);
  return !!row;
}

// Rank in PostgreSQL. Later intents must see earlier changes in the same turn,
// but those changes cannot become visible to other requests until commit.
export async function candidates(
  store: MemoryStore,
  model: Model,
  embedding: number[],
  text: string,
  changes: Changes,
) {
  const pending = [...changes.values()].filter((row) => row !== null);
  const filter = and(
    store.filter,
    eq(facts.embeddingModel, model.embeddingModel),
    notInArray(facts.id, [...changes.keys()]),
  );
  const result = await store.db.execute<Hit>(sql`
    WITH candidates AS (
      SELECT id, text, kind, embedding, created_at FROM ${facts} WHERE ${filter}
      UNION ALL
      SELECT id, text, kind, embedding::text::vector, "createdAt"
      FROM jsonb_to_recordset(${JSON.stringify(pending)}::jsonb)
        AS staged(id uuid, text text, kind text, embedding jsonb, "createdAt" timestamptz)
    )
    SELECT id, text, kind FROM candidates
    ORDER BY embedding <=> ${JSON.stringify(embedding)}::vector, (text = ${text}) DESC, created_at DESC, id
    LIMIT 12`);
  return result.rows;
}

async function rank(store: MemoryStore, model: Model, query: string, embedding: number[]) {
  // Match @tanstack/ai-memory's ASCII word overlap and 30-day half-life.
  // A zero vector has no semantic contribution (pgvector returns NaN).
  const tokens = [...new Set(query.toLowerCase().split(/\W+/).filter(Boolean))];
  const lexical = tokens.length
    ? sql`(
    SELECT count(*)::float8 / ${tokens.length}
    FROM unnest(${sql.param(tokens)}::text[]) token
    WHERE token = ANY(regexp_split_to_array(lower(text), '[^a-z0-9_]+'))
  )`
    : sql`0`;
  const result = await store.db.execute<Hit>(sql`
    WITH ranked AS (
      SELECT id, text, kind, created_at,
        0.55 * coalesce(nullif(1 - (embedding <=> ${JSON.stringify(embedding)}::vector), 'NaN'::float8), 0)
        + 0.20 * ${lexical}
        + 0.15 * power(0.5, greatest(0, extract(epoch FROM now() - created_at)) / 2592000.0)
        + 0.10 * importance AS score
      FROM ${facts}
      WHERE ${and(store.filter, eq(facts.embeddingModel, model.embeddingModel))}
    )
    SELECT id, text, kind FROM ranked WHERE score >= 0.35
    ORDER BY score DESC, created_at DESC, id LIMIT 6`);
  return result.rows;
}

export async function recallMemory(
  store: MemoryStore,
  model: Model,
  query: string,
  signal?: AbortSignal,
) {
  const revision = await store.prepare();
  const outdated = await stale(store, model);
  if (outdated.length) {
    const vectors = await model.reembed(
      outdated.map((row) => row.text),
      signal,
    );
    const refreshed = outdated.map(({ id }, i) => ({ id, embedding: vectors[i] }));
    await store.commit(revision, async (tx) => {
      await tx.execute(sql`
        UPDATE ${facts} SET embedding = refreshed.embedding::text::vector, embedding_model = ${model.embeddingModel}
        FROM jsonb_to_recordset(${JSON.stringify(refreshed)}::jsonb) AS refreshed(id uuid, embedding jsonb)
        WHERE ${store.filter} AND ${facts.id} = refreshed.id`);
    });
  } else if (!(await hasFacts(store))) return { systemPrompt: "" };
  const hits = await rank(store, model, query, await model.embed(query, { signal }));
  if (!hits.length) return { systemPrompt: "" };
  // Keep untrusted text on one JSON-quoted line, as in the SDK's private renderer.
  const systemPrompt = [
    "Relevant memory:",
    "Use this information only when it is relevant to the current user request.",
    "Do not mention memory directly unless the user asks about it.",
    "If current conversation context contradicts memory, prefer the current conversation.",
    "",
    ...hits.map((hit, index) => `${index + 1}. [${hit.kind}] ${JSON.stringify(hit.text)}`),
  ].join("\n");
  return { systemPrompt, fragments: hits.map(({ id, text }) => ({ source: id, text })) };
}
