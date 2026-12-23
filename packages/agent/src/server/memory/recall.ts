import { schema } from "@tenson/db";
import { and, eq, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";

import { MemoryError, memoryError, modelCall } from "./errors";
import type { MemoryPolicy } from "./index";
import { validVector, type MemoryModels } from "./models";
import type { MemoryStore } from "./store";

const facts = schema.agentMemories;
type Fact = typeof facts.$inferSelect;
type Hit = Pick<Fact, "id" | "text" | "kind" | "updatedAt">;
export type Changes = Map<string, Fact | null>;
export type Model = ReturnType<MemoryModels>;

function stale(store: MemoryStore, model: Model, dimensions: number) {
  return store.db
    .select({ id: facts.id, text: facts.text })
    .from(facts)
    .where(
      and(
        store.filter,
        or(
          ne(facts.embeddingModel, model.embeddingModel),
          isNull(facts.embedding),
          sql`vector_dims(${facts.embedding}) <> ${dimensions}`,
        ),
      ),
    )
    .orderBy(facts.id)
    .limit(16);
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
    isNotNull(facts.embedding),
    sql`vector_dims(${facts.embedding}) = ${embedding.length}`,
    notInArray(facts.id, [...changes.keys()]),
  );
  const result = await store.db.execute<Hit>(sql`
    WITH candidates AS MATERIALIZED (
      SELECT id, text, kind, embedding, created_at, updated_at FROM ${facts} WHERE ${filter}
      UNION ALL
      SELECT id, text, kind, embedding::text::vector, "createdAt", "updatedAt"
      FROM jsonb_to_recordset(${JSON.stringify(pending)}::jsonb)
        AS staged(id uuid, text text, kind text, embedding jsonb, "createdAt" timestamptz, "updatedAt" timestamptz)
      WHERE vector_dims(embedding::text::vector) = ${embedding.length}
    )
    SELECT id, text, kind, updated_at AS "updatedAt" FROM candidates
    ORDER BY embedding <=> ${JSON.stringify(embedding)}::vector, (text = ${text}) DESC, created_at DESC, id
    LIMIT 12`);
  return result.rows;
}

async function rank(
  store: MemoryStore,
  model: Model,
  query: string,
  embedding: number[],
  policy?: MemoryPolicy,
) {
  const topK = policy?.recallTopK ?? 6;
  const minScore = policy?.minScore ?? 0.35;
  const halfLifeSeconds = policy?.recencyHalfLifeSeconds ?? 2_592_000;
  // Keep ASCII word boundaries, and split contiguous CJK text into overlapping pairs.
  const cjk = "\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\uf900-\ufaff";
  const pattern = `[a-z0-9_]+|[${cjk}]+`;
  const tokens = [
    ...new Set(
      (query.toLowerCase().match(new RegExp(pattern, "gu")) ?? []).flatMap((word) => {
        if (/^[a-z0-9_]+$/.test(word) || word.length === 1) return [word];
        return Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2));
      }),
    ),
  ];
  const lexical = tokens.length
    ? sql`(
      SELECT count(DISTINCT term)::float8 / ${tokens.length}
      FROM regexp_matches(lower(text) COLLATE "C", ${pattern}, 'g') AS matches(word)
      CROSS JOIN LATERAL generate_series(1, CASE WHEN word[1] ~ '^[a-z0-9_]+$' THEN 1 ELSE greatest(1, length(word[1]) - 1) END) AS positions(pos)
      CROSS JOIN LATERAL (SELECT CASE WHEN word[1] ~ '^[a-z0-9_]+$' THEN word[1] ELSE substr(word[1], pos, 2) END AS term) AS terms
      WHERE term = ANY(${sql.param(tokens)}::text[])
    )`
    : sql`0`;
  const result = await store.db.execute<Omit<Hit, "updatedAt">>(sql`
    WITH eligible AS MATERIALIZED (
      SELECT * FROM ${facts} WHERE ${and(store.filter, eq(facts.embeddingModel, model.embeddingModel), isNotNull(facts.embedding), sql`vector_dims(${facts.embedding}) = ${embedding.length}`)}
    ), ranked AS (
      SELECT id, text, kind, created_at,
        0.55 * coalesce(nullif(1 - (embedding <=> ${JSON.stringify(embedding)}::vector), 'NaN'::float8), 0)
        + 0.20 * ${lexical}
        + 0.15 * power(0.5, greatest(0, extract(epoch FROM now() - created_at)) / ${halfLifeSeconds}::float8)
        + 0.10 * importance AS score
      FROM eligible
    )
    SELECT id, text, kind FROM ranked WHERE score >= ${minScore}
    ORDER BY score DESC, created_at DESC, id LIMIT ${topK}`);
  return result.rows;
}

export async function recallMemory(
  store: MemoryStore,
  model: Model,
  query: string,
  signal?: AbortSignal,
  policy?: MemoryPolicy,
) {
  signal?.throwIfAborted();
  if (model.isCurrent && !(await store.db.transaction(model.isCurrent)))
    throw new MemoryError("recall", "model_changed");
  await store.prepare();
  if (!(await hasFacts(store))) return { systemPrompt: "" };
  const embedding = await modelCall("recall", () => model.embed(query, { signal }), signal);
  if (!validVector(embedding)) throw new MemoryError("recall", "dimension_mismatch");
  await refreshEmbeddings(store, model, embedding, signal);
  const hits = await rank(store, model, query, embedding, policy);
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

export async function refreshEmbeddings(
  store: MemoryStore,
  model: Model,
  embedding: number[],
  signal?: AbortSignal,
) {
  try {
    if (!validVector(embedding)) throw new MemoryError("reembed", "dimension_mismatch");
    let conflicts = 0;
    while (true) {
      signal?.throwIfAborted();
      const revision = await store.prepare("reembed");
      const batch = await stale(store, model, embedding.length);
      if (!batch.length) return revision;
      const vectors = await modelCall(
        "reembed",
        () =>
          model.reembed(
            batch.map((row) => row.text),
            signal,
          ),
        signal,
      );
      if (
        vectors.length !== batch.length ||
        vectors.some((vector) => !validVector(vector) || vector.length !== embedding.length)
      )
        throw new MemoryError("reembed", "dimension_mismatch");
      const refreshed = batch.map(({ id }, i) => ({ id, embedding: vectors[i] }));
      try {
        await store.commit(
          revision,
          async (tx) => {
            signal?.throwIfAborted();
            if (model.isCurrent && !(await model.isCurrent(tx)))
              throw new MemoryError("reembed", "model_changed");
            await tx.execute(sql`
            UPDATE ${facts} SET embedding = refreshed.embedding::text::vector, embedding_model = ${model.embeddingModel}
            FROM jsonb_to_recordset(${JSON.stringify(refreshed)}::jsonb) AS refreshed(id uuid, embedding jsonb)
            WHERE ${store.filter} AND ${facts.id} = refreshed.id`);
          },
          "reembed",
        );
        conflicts = 0;
      } catch (cause) {
        if (!(cause instanceof MemoryError && cause.code === "conflict") || ++conflicts > 2)
          throw cause;
      }
    }
  } catch (cause) {
    throw memoryError("reembed", cause, signal);
  }
}
