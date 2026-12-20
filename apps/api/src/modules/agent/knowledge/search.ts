import { schema } from "@tenson/db";
import type { Usage } from "@tenson/metering";
import {
  ERROR_CODES,
  type AuthzSnapshot,
  type knowledgeSearchSchema,
  type knowledgeResultSchema,
} from "@tenson/shared";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { logger } from "../../../lib/observability";
import type { ApiRuntime } from "../../../lib/runtime";
import { createAgentMeter } from "../meter";
import { rerank } from "../models/rerank";
import {
  knowledgeScope,
  knowledgeBinding,
  currentKnowledgeActor,
  type KnowledgeIdentity,
} from "./access";
import { publishedDocument } from "./documents";
import { knowledgeEmbedding } from "./embedding";

const {
  agentKnowledgeBases: bases,
  agentKnowledgeDocuments: documents,
  agentKnowledgeChunks: chunks,
  sysFiles: files,
  agentModels: models,
  agentModelConnections: connections,
} = schema;
type Search = z.output<typeof knowledgeSearchSchema>;
type Result = z.output<typeof knowledgeResultSchema>;

function candidates(
  { db }: ApiRuntime,
  actor: AuthzSnapshot,
  id: number,
  fingerprint: string,
  vector: number[],
  { query, minScore, topK }: Search,
  definitionId?: number,
) {
  const terms = sql`plainto_tsquery('simple', ${query})`;
  const value = JSON.stringify(vector);
  const distance = sql`${chunks.embedding} <=> ${value}::vector`;
  // Match the partial HNSW expressions from the migration. The score cutoff
  // always uses full precision, including when the index uses halfvec.
  const dim = vector.length;
  const indexed = [768, 1024, 1536, 3072].includes(dim);
  const type = sql.raw(`${dim > 2000 ? "halfvec" : "vector"}(${dim})`);
  const nearest = indexed ? sql`${chunks.embedding}::${type} <=> ${value}::${type}` : distance;
  const limit = Math.max(20, topK * 3);
  const scope = and(
    knowledgeBinding(db, actor, definitionId),
    eq(chunks.knowledgeBaseId, id),
    publishedDocument(actor),
    eq(bases.embeddingFingerprint, fingerprint),
    minScore === undefined ? undefined : sql`1 - (${distance}) >= ${minScore}`,
  );
  const rank = (order: SQL, predicate?: SQL) =>
    db
      .select({
        documentId: chunks.documentId,
        ordinal: chunks.ordinal,
        weight:
          sql<number>`1.0 / (60 + row_number() over (order by ${order}, ${chunks.documentId}, ${chunks.ordinal}))`.as(
            "weight",
          ),
      })
      .from(chunks)
      .innerJoin(documents, eq(documents.id, chunks.documentId))
      .innerJoin(bases, eq(bases.id, chunks.knowledgeBaseId))
      .innerJoin(files, eq(files.id, documents.fileId))
      .where(and(scope, predicate))
      .orderBy(order, chunks.documentId, chunks.ordinal)
      .limit(limit);
  const ranks = unionAll(
    rank(desc(sql`ts_rank_cd(${chunks.search},${terms})`), sql`${chunks.search} @@ ${terms}`),
    rank(nearest, sql`vector_dims(${chunks.embedding}) = ${sql.raw(String(dim))}`),
  ).as("ranks");
  const score = sql<number>`sum(${ranks.weight})`.mapWith(Number);
  const fused = db
    .select({
      documentId: ranks.documentId,
      ordinal: ranks.ordinal,
      hybridScore: score.as("hybrid_score"),
    })
    .from(ranks)
    .groupBy(ranks.documentId, ranks.ordinal)
    .orderBy(desc(score), ranks.documentId, ranks.ordinal)
    .limit(limit)
    .as("fused");
  return db
    .select({
      knowledgeBaseId: chunks.knowledgeBaseId,
      documentId: chunks.documentId,
      documentName: files.originalName,
      attempt: documents.attempt,
      ordinal: chunks.ordinal,
      location: chunks.location,
      content: chunks.content,
      hybridScore: fused.hybridScore,
    })
    .from(fused)
    .innerJoin(
      chunks,
      and(
        eq(chunks.knowledgeBaseId, id),
        eq(chunks.documentId, fused.documentId),
        eq(chunks.ordinal, fused.ordinal),
      ),
    )
    .innerJoin(documents, eq(documents.id, chunks.documentId))
    .innerJoin(files, eq(files.id, documents.fileId))
    .orderBy(desc(fused.hybridScore), chunks.documentId, chunks.ordinal);
}

export async function searchKnowledge(
  runtime: ApiRuntime,
  actor: AuthzSnapshot,
  id: number,
  input: Search,
  identity: KnowledgeIdentity,
  signal: AbortSignal,
): Promise<Result> {
  const [row] = await runtime.db
    .select({
      base: bases,
      model: {
        id: models.id,
        name: models.name,
        inputPricePerMillion: models.inputPricePerMillion,
      },
      connection: connections,
    })
    .from(bases)
    .innerJoin(models, eq(models.id, bases.embeddingModelId))
    .innerJoin(connections, eq(connections.id, models.connectionId))
    .where(
      and(
        knowledgeBinding(runtime.db, actor, identity.definitionId),
        eq(bases.id, id),
        knowledgeScope(actor),
        eq(bases.status, "ready"),
        eq(models.enabled, true),
        eq(models.type, "embedding"),
      ),
    );
  if (!row) throw DomainError.notFound("errors.notFound");
  const { base, model, connection } = row;
  if (!base.embeddingFingerprint) return { hits: [], rerankStatus: "skipped" };
  const meter = createAgentMeter(runtime);
  const owner = { userId: actor.userId, deptId: actor.deptId, apiKeyId: identity.apiKeyId };
  const embed = knowledgeEmbedding(runtime.modelAccess, connection, model, meter);
  const { fingerprint, vectors } = await embed([input.query], owner, signal).catch(
    (error: unknown) => {
      signal.throwIfAborted();
      if (error instanceof DomainError) throw error;
      throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
    },
  );
  if (fingerprint !== base.embeddingFingerprint)
    throw DomainError.conflict("errors.knowledgeState");
  const reader = await currentKnowledgeActor(runtime, identity);
  const rows = await candidates(
    runtime,
    reader,
    id,
    fingerprint,
    vectors[0]!,
    input,
    identity.definitionId,
  );
  const hits = rows.map(({ attempt: _attempt, ...hit }) => ({ ...hit, rerankScore: null }));
  if (!base.rerankModelId || !rows.length)
    return {
      rerankStatus: base.rerankModelId ? "skipped" : "disabled",
      hits: hits.slice(0, input.topK),
    };
  const [ranker] = await runtime.db
    .select({ name: models.name, connection: connections })
    .from(models)
    .innerJoin(connections, eq(connections.id, models.connectionId))
    .where(
      and(eq(models.id, base.rerankModelId), eq(models.enabled, true), eq(models.type, "rerank")),
    );
  const result: Result = { hits, rerankStatus: "degraded" };
  try {
    if (!ranker) throw new Error("Rerank unavailable");
    const target = runtime.modelAccess.remote(ranker.connection);
    const usage: Usage = {
      ...owner,
      metricCode: "ai.requests",
      quantity: 1n,
      metadata: { activity: "knowledge.rerank" },
    };
    const decision = await meter?.admit(usage);
    if (decision && decision.status !== 200) throw new Error("Quota exceeded");
    signal.throwIfAborted();
    await meter?.record(usage);
    const { results, tokens } = await rerank(
      { ...target, name: ranker.name },
      runtime.modelAccess.hostsFor(target),
      signal,
      input.query,
      hits.map((h) => h.content),
    );
    if (tokens !== undefined)
      await meter?.record({ ...usage, metricCode: "ai.tokens", quantity: BigInt(tokens) });
    result.hits = results
      .sort((a, b) => b.score - a.score)
      .map(({ index, score }) => ({ ...hits[index]!, rerankScore: score }));
    result.rerankStatus = "applied";
  } catch {
    signal.throwIfAborted();
    logger.warn(
      { scope: "knowledge", knowledgeBaseId: id, modelId: base.rerankModelId },
      "Rerank unavailable, returning hybrid ranks",
    );
  }
  // An upstream request can outlive withdrawal or a complete reindex. Check
  // publication again, including the original indexing attempt, before delivery.
  const recipient = await currentKnowledgeActor(runtime, identity);
  const live = await runtime.db
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(bases, eq(bases.id, documents.knowledgeBaseId))
    .innerJoin(files, eq(files.id, documents.fileId))
    .where(
      and(
        knowledgeBinding(runtime.db, recipient, identity.definitionId),
        eq(bases.id, id),
        publishedDocument(recipient),
        inArray(
          documents.attempt,
          rows.map((row) => row.attempt),
        ),
      ),
    );
  const allowed = new Set(live.map((row) => row.id));
  result.hits = result.hits.filter((hit) => allowed.has(hit.documentId)).slice(0, input.topK);
  return result;
}
