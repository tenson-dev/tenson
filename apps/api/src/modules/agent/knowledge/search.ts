import { schema } from "@tenson/db";
import type { Usage } from "@tenson/metering";
import {
  ERROR_CODES,
  knowledgeHitKey,
  type AuthzSnapshot,
  type KnowledgeHit,
  type knowledgeSearchSchema,
  type knowledgeResultSchema,
} from "@tenson/shared";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { logger } from "../../../lib/infra/observability";
import type { AgentServices } from "../chat/runtime";
import { rerank } from "../models/rerank";
import { createAgentMeter } from "../observability/meter";
import {
  knowledgeScope,
  knowledgeBinding,
  currentKnowledgeActor,
  type KnowledgeIdentity,
} from "./access";
import { embeddingModel, embeddingSlot, rerankAssignment } from "./assignments";
import { publishedDocument, sectionOfChunk } from "./documents";
import { knowledgeEmbedding } from "./indexing/embedding";
import { lexicalQuery } from "./indexing/fts";

const {
  agentKnowledgeBases: bases,
  agentKnowledgeDocuments: documents,
  agentKnowledgeChunks: chunks,
  agentKnowledgeSections: sections,
  sysFiles: files,
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;
type Search = z.output<typeof knowledgeSearchSchema>;
type Result = z.output<typeof knowledgeResultSchema>;

function candidates(
  { db, knowledgeFts }: AgentServices,
  actor: AuthzSnapshot,
  id: number,
  fingerprint: string,
  vector: number[],
  { query, minScore, topK }: Search,
  definitionId?: number,
  definitionVersionId?: number,
) {
  const lexical = lexicalQuery(query, knowledgeFts);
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
    knowledgeBinding(db, actor, definitionId, definitionVersionId),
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
    rank(desc(lexical.score), lexical.predicate),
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
      headingPath: chunks.headingPath,
      sectionId: chunks.sectionId,
      parent: { content: sections.content, location: sections.location },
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
    .leftJoin(sections, sectionOfChunk)
    .orderBy(desc(fused.hybridScore), chunks.documentId, chunks.ordinal);
}

type Parent = Pick<KnowledgeHit, "content" | "location">;
export function parentHits(hits: KnowledgeHit[], parents: Map<number, Parent>, topK: number) {
  // Deduplicate only after the final ranking so the winning child's ordinal
  // and scores remain attached to the returned section.
  const seen = new Set<string>();
  const selected: KnowledgeHit[] = [];
  for (const hit of hits) {
    const key = knowledgeHitKey(hit);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(hit.sectionId == null ? hit : { ...hit, ...parents.get(hit.sectionId) });
    if (selected.length === topK) break;
  }
  return selected;
}

export interface EmbeddedKnowledgeQuery {
  fingerprint: string;
  vector: number[];
}

export async function embedKnowledgeQuery(
  runtime: AgentServices,
  actor: AuthzSnapshot,
  query: string,
  apiKeyId: string | undefined,
  signal: AbortSignal,
): Promise<EmbeddedKnowledgeQuery> {
  const [row] = await runtime.db
    .select({
      model: {
        id: models.id,
        name: models.name,
        inputPricePerMillion: models.inputPricePerMillion,
      },
      connection: connections,
    })
    .from(assignments)
    .innerJoin(models, embeddingModel)
    .innerJoin(connections, eq(connections.id, models.connectionId))
    .where(embeddingSlot)
    .limit(1);
  if (!row) throw DomainError.conflict("errors.knowledgeState");
  const meter = createAgentMeter(runtime);
  const owner = { userId: actor.userId, deptId: actor.deptId, apiKeyId };
  const embed = knowledgeEmbedding(runtime.modelAccess, row.connection, row.model, meter);
  const { fingerprint, vectors } = await embed([query], owner, signal).catch((error: unknown) => {
    signal.throwIfAborted();
    if (error instanceof DomainError) throw error;
    throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
  });
  return { fingerprint, vector: vectors[0]! };
}

export async function searchKnowledge(
  runtime: AgentServices,
  actor: AuthzSnapshot,
  id: number,
  input: Search,
  identity: KnowledgeIdentity,
  signal: AbortSignal,
  precomputed?: EmbeddedKnowledgeQuery,
): Promise<Result> {
  const [row] = await runtime.db
    .select({
      base: { status: bases.status, embeddingFingerprint: bases.embeddingFingerprint },
      model: {
        id: models.id,
        name: models.name,
        inputPricePerMillion: models.inputPricePerMillion,
      },
      connection: connections,
    })
    .from(bases)
    .leftJoin(assignments, embeddingSlot)
    .leftJoin(models, embeddingModel)
    .leftJoin(connections, eq(connections.id, models.connectionId))
    .where(
      and(
        knowledgeBinding(runtime.db, actor, identity.definitionId, identity.definitionVersionId),
        eq(bases.id, id),
        knowledgeScope(actor),
      ),
    );
  if (!row) throw DomainError.notFound("errors.notFound");
  const { base, model, connection } = row;
  if (!model || !connection) throw DomainError.conflict("errors.knowledgeState");
  if (base.status !== "ready") throw DomainError.notFound("errors.notFound");
  if (!base.embeddingFingerprint) return { hits: [], rerankStatus: "skipped" };
  const meter = createAgentMeter(runtime);
  const owner = { userId: actor.userId, deptId: actor.deptId, apiKeyId: identity.apiKeyId };
  let fingerprint: string;
  let vector: number[];
  if (precomputed) {
    ({ fingerprint, vector } = precomputed);
  } else {
    const embed = knowledgeEmbedding(runtime.modelAccess, connection, model, meter);
    const embedded = await embed([input.query], owner, signal).catch((error: unknown) => {
      signal.throwIfAborted();
      if (error instanceof DomainError) throw error;
      throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
    });
    fingerprint = embedded.fingerprint;
    vector = embedded.vectors[0]!;
  }
  if (fingerprint !== base.embeddingFingerprint)
    throw DomainError.conflict("errors.knowledgeState");
  const reader = await currentKnowledgeActor(runtime, identity);
  const rows = await candidates(
    runtime,
    reader,
    id,
    fingerprint,
    vector,
    input,
    identity.definitionId,
    identity.definitionVersionId,
  );
  const parents = new Map<number, Parent>();
  const hits = rows.map(({ attempt: _attempt, parent, ...hit }) => {
    if (hit.sectionId !== null && parent) parents.set(hit.sectionId, parent);
    return { ...hit, rerankScore: null };
  });
  const [ranker] = await runtime.db
    .select({ id: models.id, name: models.name, connection: connections })
    .from(assignments)
    .innerJoin(models, rerankAssignment)
    .innerJoin(connections, eq(connections.id, models.connectionId));
  if (!ranker || !rows.length)
    return {
      rerankStatus: ranker ? "skipped" : "disabled",
      hits: parentHits(hits, parents, input.topK),
    };
  const result: Result = { hits, rerankStatus: "degraded" };
  try {
    const target = runtime.modelAccess.remote(ranker.connection);
    const usage: Usage = {
      ...owner,
      metricCode: "ai.requests",
      quantity: 1n,
      metadata: { activity: "knowledge.rerank" },
    };
    const decision = await meter.admit(usage);
    if (decision.status !== 200) throw new Error("Quota exceeded");
    signal.throwIfAborted();
    await meter.record(usage);
    const { results, tokens } = await rerank(
      { ...target, name: ranker.name },
      runtime.modelAccess.hostsFor(target),
      signal,
      input.query,
      hits.map((h) => h.content),
    );
    if (tokens !== undefined)
      await meter.record({ ...usage, metricCode: "ai.tokens", quantity: BigInt(tokens) });
    result.hits = results
      .sort((a, b) => b.score - a.score)
      .map(({ index, score }) => ({ ...hits[index]!, rerankScore: score }));
    result.rerankStatus = "applied";
  } catch {
    signal.throwIfAborted();
    logger.warn(
      { scope: "knowledge", knowledgeBaseId: id, modelId: ranker.id },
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
        knowledgeBinding(
          runtime.db,
          recipient,
          identity.definitionId,
          identity.definitionVersionId,
        ),
        eq(bases.id, id),
        publishedDocument(recipient),
        eq(bases.embeddingFingerprint, fingerprint),
        inArray(
          documents.attempt,
          rows.map((row) => row.attempt),
        ),
      ),
    );
  const allowed = new Set(live.map((row) => row.id));
  result.hits = parentHits(
    result.hits.filter((hit) => allowed.has(hit.documentId)),
    parents,
    input.topK,
  );
  return result;
}
