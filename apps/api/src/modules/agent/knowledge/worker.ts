import { schema, type Database } from "@tenson/db";
import { Worker } from "bullmq";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { Redis } from "ioredis";

import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../../lib/bullmq";
import type { SettingsReader } from "../../settings/reader";
import type { ObjectStorageClient } from "../../storage";
import { createAgentMeter } from "../meter";
import type { ModelAccess } from "../models/connection";
import { activeModelTarget, modelTarget } from "../models/target";
import { knowledgeReference } from "./access";
import { chunkDocument } from "./chunks";
import { knowledgeEmbedding } from "./embedding";
import { searchVector, type KnowledgeFts } from "./fts";
import {
  DEFAULT_PARSER_TIMEOUT_MS,
  DEFAULT_PARSER_CONCURRENCY,
  parseDocument,
  ParserFailure,
  type DocumentParser,
} from "./parsers";

const {
  agentKnowledgeBases: bases,
  agentKnowledgeDocuments: documents,
  agentKnowledgeChunks: chunks,
  agentKnowledgeSections: sections,
  agentModels: models,
  agentModelConnections: connections,
  sysFiles: files,
  sysAttachments: links,
} = schema;
type Task = Pick<typeof documents.$inferSelect, "id" | "attempt"> & { apiKeyId?: string };
interface Dependencies {
  db: Database;
  redis: Redis;
  queueRegistry: QueueRegistry;
  storage: ObjectStorageClient;
  access: ModelAccess;
  metering: Parameters<typeof createAgentMeter>[0]["metering"];
  settings?: SettingsReader;
  knowledge?: KnowledgeRuntimeConfig;
}

export interface KnowledgeRuntimeConfig {
  fts?: KnowledgeFts;
  documentParser?: DocumentParser;
  documentParserMode?: "fallback" | "always";
  documentParserTimeoutMs?: number;
  documentParserConcurrency?: number;
}
export function createKnowledgeIndex(deps: Dependencies) {
  const { db, redis, queueRegistry, access, storage, knowledge = {} } = deps;
  const meter = createAgentMeter(deps);
  const queueName = QUEUE_NAMES.KNOWLEDGE;
  const queue = createManagedQueueHandle<Task>(redis, queueName, {
    queueRegistry,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  let worker: ReturnType<typeof wrapManagedWorker<Task>> | undefined;

  async function processTask({ id, attempt, apiKeyId }: Task) {
    const current = and(
      eq(documents.id, id),
      eq(documents.attempt, attempt),
      eq(documents.status, "processing"),
    );
    const [doc] = await db
      .update(documents)
      .set({ status: "processing", updatedAt: new Date() })
      .where(
        and(
          eq(documents.id, id),
          eq(documents.attempt, attempt),
          inArray(documents.status, ["pending", "processing"]),
        ),
      )
      .returning();
    if (!doc) return;
    let error: NonNullable<typeof doc.error> = "parse";
    const sectionFilter = and(
      eq(sections.knowledgeBaseId, doc.knowledgeBaseId),
      eq(sections.documentId, id),
    );
    try {
      const live = and(current, eq(bases.status, "ready"), eq(files.status, "ready"));
      const [row] = await db
        .select({ base: bases, file: files, model: models, connection: connections })
        .from(documents)
        .innerJoin(bases, eq(bases.id, documents.knowledgeBaseId))
        .innerJoin(files, eq(files.id, documents.fileId))
        .innerJoin(models, eq(models.id, bases.embeddingModelId))
        .innerJoin(connections, eq(connections.id, models.connectionId))
        .innerJoin(
          links,
          and(
            eq(links.entityType, knowledgeReference.entityType),
            eq(links.fileId, documents.fileId),
            eq(links.entityId, String(id)),
          ),
        )
        .where(live);
      if (!row) throw new Error("Source withdrawn");
      const { base, model, connection, file } = row;
      const parsing = AbortSignal.timeout(
        knowledge.documentParserTimeoutMs ?? DEFAULT_PARSER_TIMEOUT_MS,
      );
      const parsed = await parseDocument(
        storage,
        file,
        parsing,
        knowledge.documentParser,
        knowledge.documentParserMode,
        base.chunkStrategy,
      );
      const { pieces, sections: parents } = chunkDocument(parsed, base, parsing);
      const sectionIds = new Map<number, number>();
      const signal = AbortSignal.timeout(300000);
      error = "embedding";
      const target = modelTarget({
        assignment: { modelId: model.id },
        name: model.name,
        connection,
      });
      const embed = knowledgeEmbedding(access, connection, model, meter);
      const owner = { userId: doc.updatedBy, deptId: base.deptId, apiKeyId };
      const belongs = and(eq(chunks.knowledgeBaseId, base.id), eq(chunks.documentId, id));
      // Stalled jobs can resume with the same attempt. Partial batches are never
      // visible until the last transaction publishes the complete document.
      for (let i = 0; i < pieces.length; i += 16) {
        const batch = pieces.slice(i, i + 16);
        const [valid] = await activeModelTarget(db, target, "embedding");
        const [visible] = await db
          .select({ id: documents.id })
          .from(documents)
          .innerJoin(bases, eq(bases.id, documents.knowledgeBaseId))
          .innerJoin(files, eq(files.id, documents.fileId))
          .where(live);
        if (!valid || !visible) throw new Error("Source changed");
        const { fingerprint, vectors } = await embed(
          batch.map((p) => p.content),
          owner,
          signal,
        );
        await db.transaction(async (tx) => {
          const [space] = await tx
            .update(bases)
            .set({ embeddingFingerprint: fingerprint })
            .where(
              and(
                eq(bases.id, base.id),
                eq(bases.embeddingModelId, model.id),
                eq(bases.status, "ready"),
                or(isNull(bases.embeddingFingerprint), eq(bases.embeddingFingerprint, fingerprint)),
              ),
            )
            .returning({ id: bases.id });
          if (!space) throw new Error("Embedding space changed");
          const count = i + batch.length;
          const [active] = await tx
            .update(documents)
            .set({
              chunkCount: count,
              status: count === pieces.length ? "ready" : "processing",
              embeddingFingerprint: fingerprint,
              updatedAt: new Date(),
            })
            .where(current)
            .returning({ id: documents.id });
          if (!active) throw new Error("Attempt superseded");
          if (i === 0) {
            await tx.delete(chunks).where(belongs);
            await tx.delete(sections).where(sectionFilter);
          }
          // A section can span embedding batches. Insert it with its first child
          // under the same attempt guard, then reuse its identity for later batches.
          const ordinals = new Set(
            batch.flatMap(({ sectionOrdinal }) =>
              sectionOrdinal && !sectionIds.has(sectionOrdinal) ? [sectionOrdinal] : [],
            ),
          );
          if (ordinals.size) {
            const inserted = await tx
              .insert(sections)
              .values(
                [...ordinals].map((ordinal) => ({
                  ...parents[ordinal - 1]!,
                  knowledgeBaseId: base.id,
                  documentId: id,
                })),
              )
              .returning({ id: sections.id, ordinal: sections.ordinal });
            for (const parent of inserted) sectionIds.set(parent.ordinal, parent.id);
          }
          await tx.insert(chunks).values(
            batch.map(({ sectionOrdinal, ...piece }, j) => ({
              ...piece,
              sectionId: sectionOrdinal ? sectionIds.get(sectionOrdinal) : null,
              search: searchVector(piece.content, knowledge.fts),
              knowledgeBaseId: base.id,
              documentId: id,
              embedding: vectors[j]!,
            })),
          );
        });
      }
    } catch (cause) {
      if (cause instanceof ParserFailure) error = cause.code;
      // Never persist upstream error bodies, credentials or extracted text.
      await db.transaction(async (tx) => {
        const [failed] = await tx
          .update(documents)
          .set({
            status: "failed",
            error,
            chunkCount: 0,
            embeddingFingerprint: null,
            updatedAt: new Date(),
          })
          .where(current)
          .returning({ id: documents.id });
        if (failed) {
          await tx.delete(sections).where(sectionFilter);
          await tx
            .delete(chunks)
            .where(and(eq(chunks.knowledgeBaseId, doc.knowledgeBaseId), eq(chunks.documentId, id)));
        }
      });
    }
  }
  return {
    async enqueue(tasks: Task[]) {
      if (!tasks.length) return;
      try {
        await queue
          .getQueue()
          .addBulk(tasks.map((data) => ({ name: "index", data, opts: { jobId: data.attempt } })));
      } catch {
        await db
          .update(documents)
          .set({ status: "failed", error: "queue", updatedAt: new Date() })
          .where(
            and(
              inArray(
                documents.attempt,
                tasks.map((t) => t.attempt),
              ),
              eq(documents.status, "pending"),
            ),
          );
      }
    },
    startWorker() {
      worker ??= wrapManagedWorker(
        new Worker<Task>(queueName, (job) => processTask(job.data), {
          connection: createBullMQConnectionOptions(redis),
          prefix: BULLMQ_KEY_PREFIX,
          concurrency: knowledge.documentParser
            ? (knowledge.documentParserConcurrency ?? DEFAULT_PARSER_CONCURRENCY)
            : 1,
        }),
        { queueName, logTag: "agent:knowledge" },
      );
      return worker;
    },
    async close() {
      await worker?.close();
      await queue.close();
    },
  };
}
