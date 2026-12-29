import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";

import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";
import ExcelJS from "exceljs";
import { zipSync } from "fflate";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { checkKnowledgeFts } from "../../src/modules/agent/knowledge/indexing/fts";
import type { KnowledgeRuntimeConfig } from "../../src/modules/agent/knowledge/indexing/worker";
import type { AgentModelScenes } from "../../src/modules/agent/models/schema";
import { agentTurn } from "../support/agent-turn";
import { createAttachmentParticipantFactory } from "../support/file-upload";
import {
  createTestSession,
  createApiTestHarness,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";
import { createInMemoryObjectStorageClient } from "../support/in-memory-object-storage";
import { samplePdf } from "../support/pdf";

const adapter = fakeText();
const path = "/api/agents/knowledge";
const models = "/api/agents/models";
const runtimePath = "/api/agents/settings/knowledge-runtime";
let chatModelId: string;
let assigned: NonNullable<AgentModelScenes["knowledge"]>;
let h: ApiTestHarness, admin: TestSession;
const calls: string[] = [];
let fail = false;
let changeEmbedding: (() => Promise<void>) | undefined;
let revokeRoleId: number | undefined;
const server = createServer((req, res) => {
  void json(req)
    .then(async (payload) => {
      if (req.url === "/v1/rerank") {
        const { query, documents, model, top_n } = payload as {
          query: string;
          documents: string[];
          model: string;
          top_n: number;
        };
        if (
          req.headers.authorization !== "Bearer sk-knowledge-secret" ||
          model !== "rank" ||
          top_n !== documents.length
        ) {
          res.writeHead(401).end();
          return;
        }
        if (query === "revoke" && revokeRoleId) {
          const updated = await admin.json("/api/roles/" + revokeRoleId, "PATCH", {
            permissionCodes: [PERMISSIONS.AGENT_CHAT],
          });
          if (updated.status !== 200) throw new Error("Role update failed");
        }
        if (query === "timeout") return;
        if (query === "withdraw" && retireFileId) {
          await h.pool.query("UPDATE sys_files SET status='quarantined' WHERE id=$1", [
            retireFileId,
          ]);
        }
        if (query === "outage") {
          res.writeHead(503).end("sk-knowledge-secret");
          return;
        }
        res.end(
          JSON.stringify({
            results: documents
              .map((s, index) => ({ index, relevance_score: s === "Paid holiday" ? 0.98 : 0.12 }))
              .reverse(),
          }),
        );
        return;
      }
      const { input } = payload as { input: string[] };
      if (input[0]?.startsWith("Switch embedding")) await changeEmbedding?.();
      if (input[0] === "Withdraw during rebuild" && retireFileId) {
        await h.pool.query("UPDATE sys_files SET status='pending_cleanup' WHERE id=$1", [
          retireFileId,
        ]);
      }
      if (
        req.url !== "/v1/embeddings" ||
        req.headers.authorization !== "Bearer sk-knowledge-secret"
      ) {
        res.writeHead(401).end();
        return;
      }
      calls.push(...input);
      if (fail) {
        res.writeHead(500).end("sk-knowledge-secret");
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          data: input.map((s, index) => ({
            embedding: s === "Vacation policy" ? [1, 0, 0] : [1, 2, 3],
            index,
          })),
          usage: { prompt_tokens: 7, total_tokens: 7 },
        }),
      );
    })
    .catch(() => res.writeHead(500).end());
});
let retireFileId: number | undefined;
const fields = {
  name: "Handbook",
  description: "Staff",
  deptId: 0,
  allowedRoleIds: [],
};
let connectionId: string;
async function model(name: string, type: string) {
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await admin.json(models, "POST", {
    name,
    type,
    enabled: true,
    inputPricePerMillion: type === "embedding" ? 250000 : null,
    displayName: name,
    supportsVision: false,
    ...(connectionId
      ? { connectionId }
      : {
          connection: {
            name: "Local",
            provider: "custom",
            baseUrl: `http://${host}/v1`,
            apiKey: "sk-knowledge-secret",
            accountId: "",
            gatewayId: "",
          },
        }),
  });
  expect(response.status).toBe(201);
  const result = (await response.json()) as { id: string; connectionId: string };
  connectionId = result.connectionId;
  return result.id;
}
async function assign(knowledge: AgentModelScenes["knowledge"]) {
  const response = await admin.json("/api/agents/settings/scenes", "PUT", {
    chat: { modelId: chatModelId, api: "chat-completions", reasoningEffort: null },
    memory: null,
    knowledge,
    evaluation: null,
    attachmentTranscriptionModelId: null,
  });
  expect(response.status).toBe(200);
}

const knowledge: KnowledgeRuntimeConfig = {
  documentParserMode: "fallback",
  documentParser: {
    supports: (mime) => mime === "application/pdf",
    async parse({ file }) {
      if (file.originalName === "unavailable.pdf") throw new Error("secret upstream response");
      return {
        blocks: [
          { type: "paragraph", text: "OCR page", location: { unit: "page", start: 1, end: 1 } },
        ],
      };
    },
  },
};
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  h = await createApiTestHarness({
    seed: true,
    knowledge,
    agent: { adapter, sampleRate: 0 },
    objectStorage: createInMemoryObjectStorageClient(),
    modelAllowedHosts: [`127.0.0.1:${(server.address() as AddressInfo).port}`],
    // All scenarios share the same admin, including uploads and participant setup.
    rateLimit: { mutation: { windowMs: 60_000, max: 300 } },
  });
  admin = await h.signIn("admin", "Admin123!");
  fields.deptId = h.seeded!.rootDepartment.id;
  chatModelId = await model("chat", "llm");
  assigned = {
    embeddingModelId: await model("embed", "embedding"),
    rerankModelId: await model("rank", "rerank"),
  };
  await assign(assigned);
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
});
afterAll(async () => {
  await h?.dispose();
  await server[Symbol.asyncDispose]();
});
it("refuses absent optional extensions on the stock pgvector database", async () => {
  await checkKnowledgeFts(h.db, { engine: "regconfig", config: "simple" });
  for (const engine of ["pg_bigm", "pgroonga"] as const) {
    await expect(checkKnowledgeFts(h.db, { engine })).rejects.toThrow(
      `KNOWLEDGE_FTS=${engine} requires PostgreSQL extension ${engine}`,
    );
  }
});

const baseId = (url: string) => Number(url.split("/").at(-1));
async function baseStates(...urls: string[]) {
  const list = (await (await admin.request(path)).json()) as { id: number; status: string }[];
  return urls.map((url) => list.find((row) => row.id === baseId(url))?.status);
}

async function create() {
  const r = await admin.json(path, "POST", fields);
  expect(r.status).toBe(201);
  return path + "/" + ((await r.json()) as { id: number }).id;
}
it("exposes only runtime metadata to Agent Settings readers", async () => {
  const response = await admin.request(runtimePath);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    ftsEngine: "builtin",
    ftsConfig: null,
    parserConfigured: true,
    parserMode: "fallback",
  });
});

it("audits ownership changes and protects assigned models independently of Knowledge Bases", async () => {
  const base = await create();
  expect(await (await admin.request(path)).json()).toEqual([
    {
      id: baseId(base),
      ...fields,
      status: "ready",
      documentCount: 0,
      chunkCount: 0,
      boundAgents: [],
    },
  ]);
  expect((await admin.json(path, "POST", { ...fields, chunkSize: 64 })).status).toBe(400);
  expect((await admin.json(base, "PUT", { ...fields, ...assigned })).status).toBe(400);
  expect((await admin.request(base, { method: "DELETE" })).status).toBe(200);
  for (const [id, type, name] of [
    [assigned.embeddingModelId, "embedding", "embed"],
    [assigned.rerankModelId, "rerank", "rank"],
  ]) {
    const target = models + "/" + id;
    expect(
      (
        await admin.json(target, "PUT", {
          name,
          type,
          displayName: name,
          supportsVision: false,
          enabled: false,
          connectionId,
        })
      ).status,
    ).toBe(409);
    expect((await admin.request(target, { method: "DELETE" })).status).toBe(409);
  }
  expect(await (await admin.request(path)).json()).toEqual([]);
  const logs = await h.db.select().from(schema.sysAuditLogs);
  expect(logs).toContainEqual(
    expect.objectContaining({
      action: "agent:knowledge:create",
      payload: expect.objectContaining({ after: expect.objectContaining({ name: fields.name }) }),
    }),
  );
});

async function upload(
  contents: string | Buffer,
  name = "guide.txt",
  mimeType = "text/plain",
  session: TestSession = admin,
) {
  const body = Buffer.from(contents);
  const signed = await session.json("/api/files/presign-upload", "POST", {
    fileName: name,
    mimeType,
    bizType: "standalone",
    sizeBytes: body.length,
  });
  expect(signed.status).toBe(201);
  const { fileId, uploadUrl } = (await signed.json()) as { fileId: number; uploadUrl: string };
  const key = decodeURIComponent(new URL(uploadUrl).pathname.split("/").slice(2).join("/"));
  await h.objectStorage.putObject({ key, body, contentType: mimeType });
  expect((await session.json(`/api/files/${fileId}/confirm`, "POST")).status).toBe(200);
  return fileId;
}

async function documents(base: string) {
  const response = await admin.request(base + "/documents");
  expect(response.status).toBe(200);
  return (await response.json()) as {
    id: number;
    status: string;
    embeddingFingerprint: string | null;
    chunkCount: number;
    error: string | null;
  }[];
}
async function indexed(base: string, status = "ready") {
  return await expect
    .poll(async () => (await documents(base))[0]?.status, { timeout: 12000 })
    .toBe(status);
}

it("splits text using built-in chunk defaults and rejects oversized whitespace floods", async () => {
  const base = await create();
  const short = await upload("x".repeat(600));
  expect((await admin.json(base + "/documents", "POST", { fileIds: [short] })).status).toBe(202);
  await indexed(base);
  expect((await documents(base))[0]?.chunkCount).toBe(2);
  // A nonblank suffix would be indexed if only published chunks consumed the limit.
  const flood = await upload(" ".repeat(4_100_000) + "end");
  expect((await admin.json(base + "/documents", "POST", { fileIds: [flood] })).status).toBe(202);
  await indexed(base, "failed");
  expect((await documents(base))[0]).toMatchObject({ error: "parse", chunkCount: 0 });
  expect((await admin.json(base, "DELETE")).status).toBe(200);
});

it("indexes a batch of managed Files, meters the upstream and revokes chunks with the original", async () => {
  const base = await create();
  const boundaryChunk = "boundary" + "B".repeat(64);
  const first = await upload("A".repeat(448) + boundaryChunk);
  const second = await upload("# Guide", "guide.md");
  const target = base + "/documents";
  expect((await admin.json(target, "POST", { fileIds: [first, second] })).status).toBe(202);
  await expect
    .poll(async () => (await documents(base)).map((d) => d.status), { timeout: 12000 })
    .toEqual(["ready", "ready"]);
  const doc = (await documents(base)).find((d) => d.chunkCount === 2)!;
  expect(doc.embeddingFingerprint).toBeTruthy();
  expect(calls).toContain(boundaryChunk);
  const matching = await h.pool.query(
    "SELECT vector_dims(embedding) AS dims FROM agent_knowledge_chunks WHERE document_id=$1 AND search @@ plainto_tsquery('simple', $2)",
    [doc.id, boundaryChunk],
  );
  expect(matching.rows).toEqual([{ dims: 3 }]);
  expect((await admin.request("/api/files/" + first, { method: "DELETE" })).status).toBe(409);
  const preview = target + "/" + doc.id + "/chunks?page=2&pageSize=1";
  expect(await (await admin.request(preview)).json()).toMatchObject({
    total: 2,
    items: [{ ordinal: 2, content: boundaryChunk, location: { unit: "line", start: 1 } }],
  });
  await expect
    .poll(() => h.db.select().from(schema.usageEvents), { timeout: 10000 })
    .toContainEqual(
      expect.objectContaining({
        deptId: fields.deptId,
        metricCode: "ai.tokens",
        quantity: 7n,
        estimatedCostMicroUsd: 2n,
        metadata: expect.objectContaining({
          activity: "knowledge.embed",
          modelId: assigned.embeddingModelId,
        }),
      }),
    );
  await h.pool.query("update sys_files set status='quarantined' where id=$1", [first]);
  expect(
    await (await admin.json(base + "/search", "POST", { query: "boundary", topK: 5 })).json(),
  ).toMatchObject({ hits: [{ content: "# Guide" }] });
  expect((await admin.request(preview)).status).toBe(404);
  expect(
    (await h.pool.query("SELECT id FROM agent_knowledge_sections WHERE document_id=$1", [doc.id]))
      .rows,
  ).toEqual([]);
  expect(await documents(base)).toContainEqual(
    expect.objectContaining({ status: "revoked", chunkCount: 0 }),
  );
  expect(
    (await h.pool.query("select * from agent_knowledge_chunks where document_id=$1", [doc.id]))
      .rows,
  ).toEqual([]);
  expect((await admin.request(base, { method: "DELETE" })).status).toBe(200);
  expect(
    (await h.pool.query("select * from sys_attachments where file_id=any($1)", [[first, second]]))
      .rows,
  ).toEqual([]);
});

it("reports embedding outages and quota exhaustion without publishing a failed rebuild", async ({
  onTestFinished,
}) => {
  const base = await create();
  const fileId = await upload("Quota test");
  expect((await admin.json(base + "/documents", "POST", { fileIds: [fileId] })).status).toBe(202);
  await indexed(base);
  const search = () => admin.json(base + "/search", "POST", { query: "Quota", topK: 1 });
  fail = true;
  try {
    const outage = await search();
    expect(outage.status).toBe(503);
    expect(await outage.json()).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      messageKey: "errors.unavailable",
    });
  } finally {
    fail = false;
  }
  const quotas = "/api/metering/quotas";
  const quota = await admin.json(quotas, "POST", {
    scopeType: "user",
    scopeId: h.seeded!.superAdminUserId,
    metricCode: "ai.tokens",
    period: "month",
    limit: 7,
  });
  expect(quota.status).toBe(201);
  const { id } = (await quota.json()) as { id: number };
  onTestFinished(async () => {
    expect((await admin.request(quotas + "/" + id, { method: "DELETE" })).status).toBe(200);
  });
  expect((await search()).status).toBe(200);
  const count = calls.length;
  const blocked = await search();
  expect(blocked.status).toBe(402);
  expect(await blocked.json()).toMatchObject({
    code: "RATE_LIMITED",
    messageKey: "errors.quotaExceeded",
  });
  expect((await admin.json(base + "/rebuild", "POST")).status).toBe(202);
  await indexed(base, "failed");
  expect((await documents(base))[0]).toMatchObject({ error: "embedding", chunkCount: 0 });
  expect(calls).toHaveLength(count);
});

it("retries failures and requires reindexing only populated bases when the embedding assignment changes", async ({
  onTestFinished,
}) => {
  onTestFinished(() => assign(assigned));
  const base = await create();
  const fileId = await upload("private");
  fail = true;
  const target = base + "/documents";
  expect((await admin.json(target, "POST", { fileIds: [fileId] })).status).toBe(202);
  await indexed(base, "failed");
  const failed = (await documents(base))[0]!;
  expect(failed.error).toBe("embedding");
  fail = false;
  const url = target + "/" + failed.id;
  expect((await admin.json(url + "/retry", "POST")).status).toBe(202);
  await indexed(base);
  const original = (await documents(base))[0]!.embeddingFingerprint;
  const empty = await create();
  await assign({ ...assigned, rerankModelId: null });
  expect(await baseStates(base, empty)).toEqual(["ready", "ready"]);
  await assign({ embeddingModelId: await model("other", "embedding"), rerankModelId: null });
  expect(await baseStates(base, empty)).toEqual(["needs_reindex", "ready"]);
  expect((await admin.json(base + "/search", "POST", { query: "private", topK: 2 })).status).toBe(
    404,
  );
  expect((await admin.request(url + "/chunks")).status).toBe(404);
  expect((await admin.json(base + "/rebuild", "POST")).status).toBe(202);
  await indexed(base);
  expect((await documents(base))[0]!.embeddingFingerprint).not.toEqual(original);
  expect((await admin.request(url, { method: "DELETE" })).status).toBe(200);
  expect(await documents(base)).toEqual([]);
  expect(
    (await h.pool.query("select * from sys_attachments where file_id=$1", [fileId])).rows,
  ).toEqual([]);
});

it.for(["missing", "disabled"])(
  "rejects indexing and search when the global embedding model is %s",
  async (state, { onTestFinished }) => {
    const base = await create();
    const fileId = await upload("Unconfigured embedding");
    const target = base + "/documents";
    expect((await admin.json(target, "POST", { fileIds: [fileId] })).status).toBe(202);
    await indexed(base);
    const [doc] = await documents(base);
    if (state === "missing") {
      await assign(null);
      onTestFinished(() => assign(assigned));
    } else {
      const setEnabled = async (enabled: boolean) => {
        await h.pool.query("UPDATE agent_models SET enabled=$1 WHERE id=$2", [
          enabled,
          assigned.embeddingModelId,
        ]);
      };
      await setEnabled(false);
      onTestFinished(() => setEnabled(true));
    }
    expect(await (await admin.request(path + "/options")).json()).toMatchObject({
      knowledgeReady: false,
      embeddingModelName: null,
    });
    for (const response of [
      await admin.json(target, "POST", { fileIds: [fileId] }),
      await admin.json(target + "/" + doc!.id + "/retry", "POST"),
      await admin.json(base + "/rebuild", "POST"),
      await admin.json(base + "/search", "POST", { query: "lookup", topK: 1 }),
    ]) {
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ messageKey: "errors.knowledgeState" });
    }
    expect(await documents(base)).toEqual([doc]);
  },
);

it("rejects stale vectors if the assignment changes during the first embedding batch", async ({
  onTestFinished,
}) => {
  const base = await create();
  const next = await model("replacement", "embedding");
  changeEmbedding = () => assign({ ...assigned, embeddingModelId: next });
  onTestFinished(async () => {
    changeEmbedding = undefined;
    await assign(assigned);
  });
  const fileId = await upload("Switch embedding" + "x".repeat(1200));
  expect((await admin.json(base + "/documents", "POST", { fileIds: [fileId] })).status).toBe(202);
  await indexed(base, "failed");
  expect((await documents(base))[0]).toMatchObject({
    error: "embedding",
    chunkCount: 0,
    embeddingFingerprint: null,
  });
  const { rows } = await h.pool.query(
    "SELECT embedding_fingerprint FROM agent_knowledge_bases WHERE id=$1",
    [baseId(base)],
  );
  expect(rows).toEqual([{ embedding_fingerprint: null }]);
  expect(await (await admin.request(path + "/options")).json()).toMatchObject({
    embeddingModelName: "replacement",
  });
});

it("selects only released, supported files and refuses out-of-scope or unauthorized access", async () => {
  const base = await create();
  const fileId = await upload("approved", "policy.md", "text/markdown");
  const pending = await upload("waiting");
  await h.pool.query("UPDATE sys_files SET status='pending_scan' WHERE id=$1", [pending]);
  const candidates = await admin.request(base + "/candidates?keyword=policy");
  expect(candidates.status).toBe(200);
  expect(await candidates.json()).toMatchObject({ total: 1, items: [{ id: fileId }] });
  expect(
    (await admin.json(base + "/documents", "POST", { fileIds: [fileId, pending] })).status,
  ).toBe(400);
  expect(await documents(base)).toEqual([]);
  const participant = createAttachmentParticipantFactory(h, admin);
  const self = await participant("kbself", [
    PERMISSIONS.AGENT_KNOWLEDGE_LIST,
    PERMISSIONS.AGENT_KNOWLEDGE_UPDATE,
    PERMISSIONS.AGENT_KNOWLEDGE_DELETE,
  ]);
  expect(await (await self.session.request(path)).json()).toEqual([]);
  expect((await self.session.request(base + "/documents")).status).toBe(404);
  expect((await self.session.json(base + "/rebuild", "POST")).status).toBe(404);
  expect((await self.session.request(base, { method: "DELETE" })).status).toBe(404);
  const reader = await participant("kbviewer", [PERMISSIONS.AGENT_KNOWLEDGE_LIST], "DEPT");
  expect((await reader.session.request(runtimePath)).status).toBe(403);
  expect(await (await reader.session.request(path + "/options")).json()).toEqual({
    departments: expect.any(Array),
    roles: expect.any(Array),
    knowledgeReady: true,
    embeddingModelName: "embed",
    rerankModelName: "rank",
    defaults: { retrievalTopK: 5, minScore: null },
  });
  expect(
    (await reader.session.json(base + "/documents", "POST", { fileIds: [fileId] })).status,
  ).toBe(403);
  expect((await reader.session.request(base + "/documents")).status).toBe(200);
  expect((await admin.json(base, "PUT", { ...fields, allowedRoleIds: [self.roleId] })).status).toBe(
    200,
  );
  expect((await reader.session.request(base + "/documents")).status).toBe(404);
  expect(
    (await reader.session.json(base + "/search", "POST", { query: "test", topK: 1 })).status,
  ).toBe(404);
});
it("extracts searchable text and positions from PDF, DOCX, XLSX and PPTX originals", async () => {
  const base = await create();
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Items").addRow(["Cost"]);
  const office = "application/vnd.openxmlformats-officedocument.";
  const doc = office + "wordprocessingml.document";
  const ppt = office + "presentationml.presentation";
  function zipped(type: string, part: string, xml: string, extra: Record<string, Uint8Array> = {}) {
    return Buffer.from(
      zipSync({
        "[Content_Types].xml": Buffer.from(
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/${part}" ContentType="${type}.main+xml"/></Types>`,
        ),
        [part]: Buffer.from(xml),
        ...extra,
      }),
    );
  }
  const ids = [
    await upload(Buffer.from(samplePdf(2, [2])), "pages.pdf", "application/pdf"),
    await upload(
      zipped(
        doc,
        "word/document.xml",
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Terms</w:t></w:r></w:p></w:body></w:document>',
      ),
      "rules.docx",
      doc,
    ),
    await upload(
      Buffer.from(await book.xlsx.writeBuffer()),
      "price.xlsx",
      office + "spreadsheetml.sheet",
    ),
    await upload(
      zipped(ppt, "ppt/presentation.xml", "<presentation/>", {
        "ppt/slides/slide1.xml": Buffer.from(
          '<a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>Agenda</a:t></a:r></a:p>',
        ),
      }),
      "board.pptx",
      ppt,
    ),
  ];
  expect((await admin.json(base + "/documents", "POST", { fileIds: ids })).status).toBe(202);
  await expect
    .poll(
      async () =>
        (await documents(base)).filter((d) => d.status === "processing" || d.status === "pending"),
      { timeout: 12000 },
    )
    .toHaveLength(0);
  const previews = await Promise.all(
    (await documents(base)).map(async (d) =>
      (await admin.request(base + "/documents/" + d.id + "/chunks")).json(),
    ),
  );
  expect(previews).toMatchObject([
    { items: [{ content: "Agenda", location: { unit: "slide", start: 1 } }] },
    { items: [{ content: "| Cost |\n| --- |", location: { sheet: "Items", start: 1 } }] },
    { items: [{ content: "Terms", location: { unit: "paragraph" } }] },
    {
      items: [
        { content: "OCR page", location: { unit: "page", start: 1 } },
        { content: "中文测试2", location: { unit: "page", start: 2 } },
      ],
    },
  ]);
});
it("merges scanned pages or fails the entire Knowledge Document without publishing partial text", async () => {
  const base = await create();
  const scan = await upload(samplePdf(1, []), "scan.pdf", "application/pdf");
  const mixed = await upload(samplePdf(2, [2]), "unavailable.pdf", "application/pdf");
  expect((await admin.json(base + "/documents", "POST", { fileIds: [scan, mixed] })).status).toBe(
    202,
  );
  await expect
    .poll(async () => (await documents(base)).map((doc) => doc.status), { timeout: 12000 })
    .toEqual(["failed", "ready"]);
  const [failed, ready] = await documents(base);
  expect(failed).toMatchObject({ error: "parser_unavailable", chunkCount: 0 });
  expect(
    await (await admin.request(base + "/documents/" + ready!.id + "/chunks")).json(),
  ).toMatchObject({ items: [{ content: "OCR page" }] });
  expect(
    (
      await h.pool.query("SELECT id FROM agent_knowledge_sections WHERE document_id=$1", [
        failed!.id,
      ])
    ).rows,
  ).toEqual([]);
});

it("reports local PDF failures as parse before delegating in always mode", async ({
  onTestFinished,
}) => {
  knowledge.documentParserMode = "always";
  onTestFinished(() => {
    knowledge.documentParserMode = "fallback";
  });
  expect(await (await admin.request(runtimePath)).json()).toMatchObject({ parserMode: "always" });
  const base = await create();
  const corrupt = await upload("%PDF-1.7\ninvalid\n%%EOF", "broken.pdf", "application/pdf");
  const oversized = await upload(samplePdf(501, []), "long.pdf", "application/pdf");
  expect(
    (await admin.json(base + "/documents", "POST", { fileIds: [corrupt, oversized] })).status,
  ).toBe(202);
  await expect
    .poll(
      async () =>
        (await documents(base)).map(({ status, error, chunkCount }) => ({
          status,
          error,
          chunkCount,
        })),
      { timeout: 12000 },
    )
    .toEqual([
      { status: "failed", error: "parse", chunkCount: 0 },
      { status: "failed", error: "parse", chunkCount: 0 },
    ]);
});

it("ranks CJK Knowledge Chunks with structure sections and preserves sections on rebuild", async ({
  onTestFinished,
}) => {
  onTestFinished(async () => {
    await assign(assigned);
  });
  const base = await create();
  await assign({ ...assigned, rerankModelId: null });
  const paragraph = "年度休假规则及申请流程。".repeat(50);
  const target = "# 手册\n## 休假\n" + paragraph;
  const fileId = await upload(target + "\n## 预算\n支出管理", "handbook.md", "text/markdown");
  expect((await admin.json(base + "/documents", "POST", { fileIds: [fileId] })).status).toBe(202);
  await indexed(base);
  const [doc] = await documents(base);
  const chunks = base + "/documents/" + doc!.id + "/chunks";
  const preview = (await (await admin.request(chunks)).json()) as {
    items: { sectionId: number; content: string; headingPath: string[] }[];
  };
  const part = preview.items[1]!;
  expect(part).toMatchObject({
    headingPath: ["手册", "休假"],
    section: { content: "## 休假\n" + paragraph },
  });
  expect(part.content.length).toBeLessThanOrEqual(512);
  expect(preview.items[2]?.sectionId).toBe(part.sectionId);
  const search = async () =>
    (await (
      await admin.json(base + "/search", "POST", { query: "怎样申请年度休假呢", topK: 3 })
    ).json()) as { hits: { sectionId: number }[] };
  for (const query of ["test \u0301", "b\u0308c", "สวัสดี", "\u0301", "休假\u0301申请"]) {
    const response = await admin.json(base + "/search", "POST", { query, topK: 1 });
    expect(response.status, query).toBe(200);
    expect(await response.json()).toMatchObject({
      hits: [expect.objectContaining({ sectionId: expect.any(Number) })],
    });
  }
  const result = await search();
  expect(result.hits).toHaveLength(3);
  expect(result.hits[0]).toMatchObject({
    sectionId: part.sectionId,
    headingPath: part.headingPath,
    content: "## 休假\n" + paragraph,
  });
  expect(new Set(result.hits.map((hit) => hit.sectionId)).size).toBe(3);
  expect(await baseStates(base)).toEqual(["ready"]);
  expect((await admin.json(base + "/rebuild", "POST")).status).toBe(202);
  await indexed(base);
  expect(await search()).toMatchObject({
    hits: [
      expect.objectContaining({
        headingPath: part.headingPath,
        content: "## 休假\n" + paragraph,
      }),
      expect.any(Object),
      expect.any(Object),
    ],
  });
});

it("prevents an in-flight rebuild from publishing batches after File withdrawal", async () => {
  const base = await create();
  const fileId = await upload("Withdraw during rebuild");
  const other = await upload("Keep this document");
  expect((await admin.json(base + "/documents", "POST", { fileIds: [fileId, other] })).status).toBe(
    202,
  );
  await expect
    .poll(async () => (await documents(base)).map((doc) => doc.status), { timeout: 12000 })
    .toEqual(["ready", "ready"]);
  retireFileId = fileId;
  try {
    expect((await admin.json(base + "/rebuild", "POST")).status).toBe(202);
    await expect
      .poll(async () => (await documents(base)).map((doc) => doc.status), { timeout: 12000 })
      .toEqual(["ready", "revoked"]);
    const { rows } = await h.pool.query(
      "SELECT content FROM agent_knowledge_chunks WHERE knowledge_base_id=$1",
      [Number(base.split("/").at(-1))],
    );
    expect(rows).toEqual([{ content: "Keep this document" }]);
  } finally {
    retireFileId = undefined;
  }
});

it("hides indexing status when the Knowledge Base is visible but its original File is outside Data Scope", async () => {
  const editor = await createAttachmentParticipantFactory(h, admin)("kb_editor", [
    PERMISSIONS.AGENT_KNOWLEDGE_CREATE,
    PERMISSIONS.AGENT_KNOWLEDGE_LIST,
    PERMISSIONS.AGENT_KNOWLEDGE_UPDATE,
    PERMISSIONS.SYSTEM_FILE_LIST,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  ]);
  const created = await editor.session.json(path, "POST", fields);
  expect(created.status).toBe(201);
  const base = path + "/" + ((await created.json()) as { id: number }).id;
  const fileId = await upload("restricted");
  expect((await admin.json(base + "/documents", "POST", { fileIds: [fileId] })).status).toBe(202);
  await indexed(base);
  const doc = (await documents(base))[0]!;
  expect(await (await editor.session.request(base + "/documents")).json()).toEqual([]);
  for (const status of ["ready", "processing"]) {
    await h.pool.query("UPDATE agent_knowledge_documents SET status=$1 WHERE id=$2", [
      status,
      doc.id,
    ]);
    const retry = await editor.session.json(base + "/documents/" + doc.id + "/retry", "POST");
    expect(retry.status).toBe(404);
    expect(await retry.json()).toMatchObject({ messageKey: "errors.notFound" });
    const rebuild = await editor.session.json(base + "/rebuild", "POST");
    expect(rebuild.status).toBe(400);
    expect(await rebuild.json()).toMatchObject({ messageKey: "errors.knowledgeFile" });
  }
  expect((await admin.json(base, "DELETE")).status).toBe(200);
});

it("aggregates document and chunk counts per Knowledge Base within the caller's File Data Scope", async ({
  onTestFinished,
}) => {
  const editor = await createAttachmentParticipantFactory(h, admin)("kb_counter", [
    PERMISSIONS.AGENT_KNOWLEDGE_CREATE,
    PERMISSIONS.AGENT_KNOWLEDGE_LIST,
    PERMISSIONS.AGENT_KNOWLEDGE_UPDATE,
    PERMISSIONS.SYSTEM_FILE_LIST,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    PERMISSIONS.SYSTEM_FILE_UPLOAD,
  ]);
  const createdPopulated = await editor.session.json(path, "POST", {
    ...fields,
    name: "Populated Base",
  });
  expect(createdPopulated.status).toBe(201);
  const populatedId = ((await createdPopulated.json()) as { id: number }).id;
  const populatedBase = `${path}/${populatedId}`;

  const createdEmpty = await editor.session.json(path, "POST", {
    ...fields,
    name: "Empty Base",
  });
  expect(createdEmpty.status).toBe(201);
  const emptyId = ((await createdEmpty.json()) as { id: number }).id;
  const emptyBase = `${path}/${emptyId}`;

  onTestFinished(async () => {
    await admin.json(populatedBase, "DELETE");
    await admin.json(emptyBase, "DELETE");
  });

  type ListedBase = { id: number; documentCount: number; chunkCount: number };
  const listFor = async (session: TestSession) => {
    const response = await session.request(path);
    expect(response.status).toBe(200);
    return (await response.json()) as ListedBase[];
  };
  const docsFor = async (session: TestSession, baseUrl: string) => {
    const response = await session.request(baseUrl + "/documents");
    expect(response.status).toBe(200);
    return (await response.json()) as { id: number; status: string; chunkCount: number }[];
  };

  // Admin imports a 2-chunk File outside editor's SELF File Data Scope.
  const adminFile = await upload("x".repeat(600), "admin-only.txt", "text/plain", admin);
  expect(
    (await admin.json(populatedBase + "/documents", "POST", { fileIds: [adminFile] })).status,
  ).toBe(202);
  await indexed(populatedBase);

  const editorListBefore = await listFor(editor.session);
  expect(editorListBefore.find((row) => row.id === populatedId)).toMatchObject({
    documentCount: 0,
    chunkCount: 0,
  });
  expect(editorListBefore.find((row) => row.id === emptyId)).toMatchObject({
    documentCount: 0,
    chunkCount: 0,
  });
  expect(await docsFor(editor.session, populatedBase)).toEqual([]);

  // Editor imports a 1-chunk File inside editor's SELF File Data Scope.
  const editorFile = await upload("editor guide", "editor-guide.txt", "text/plain", editor.session);
  expect(
    (await editor.session.json(populatedBase + "/documents", "POST", { fileIds: [editorFile] }))
      .status,
  ).toBe(202);
  await expect
    .poll(async () => (await documents(populatedBase)).map((doc) => doc.status), {
      timeout: 12000,
    })
    .toEqual(["ready", "ready"]);

  const adminDocs = await docsFor(admin, populatedBase);
  const editorDocs = await docsFor(editor.session, populatedBase);
  expect(adminDocs).toHaveLength(2);
  expect(editorDocs).toHaveLength(1);

  const adminPopulated = (await listFor(admin)).find((row) => row.id === populatedId);
  const adminEmpty = (await listFor(admin)).find((row) => row.id === emptyId);
  expect(adminPopulated).toMatchObject({
    documentCount: adminDocs.length,
    chunkCount: adminDocs.reduce((sum, doc) => sum + doc.chunkCount, 0),
  });
  expect(adminPopulated).toMatchObject({ documentCount: 2, chunkCount: 3 });
  expect(adminEmpty).toMatchObject({ documentCount: 0, chunkCount: 0 });

  const editorPopulated = (await listFor(editor.session)).find((row) => row.id === populatedId);
  const editorEmpty = (await listFor(editor.session)).find((row) => row.id === emptyId);
  expect(editorPopulated).toMatchObject({
    documentCount: editorDocs.length,
    chunkCount: editorDocs.reduce((sum, doc) => sum + doc.chunkCount, 0),
  });
  expect(editorPopulated).toMatchObject({ documentCount: 1, chunkCount: 1 });
  expect(editorEmpty).toMatchObject({ documentCount: 0, chunkCount: 0 });
});

it("enforces Department boundaries and blocks every knowledge mutation during Impersonation", async () => {
  const base = await create();
  const department = await admin.json("/api/departments", "POST", {
    parentId: fields.deptId,
    name: "Support",
    code: "kb_support",
    sortOrder: 1,
  });
  expect(department.status).toBe(201);
  const { id: deptId } = (await department.json()) as { id: number };
  const user = await createAttachmentParticipantFactory(h, admin)(
    "support_kb",
    [
      PERMISSIONS.AGENT_KNOWLEDGE_CREATE,
      PERMISSIONS.AGENT_KNOWLEDGE_LIST,
      PERMISSIONS.AGENT_KNOWLEDGE_UPDATE,
      PERMISSIONS.AGENT_KNOWLEDGE_DELETE,
    ],
    "DEPT",
    deptId,
  );
  expect(
    (await user.session.json(base + "/search", "POST", { query: "test", topK: 1 })).status,
  ).toBe(404);
  expect((await user.session.json(path, "POST", fields)).status).toBe(403);
  expect((await user.session.json(base, "PUT", { ...fields, deptId })).status).toBe(404);
  expect((await user.session.request(base + "/documents")).status).toBe(404);
  expect((await user.session.json(path, "POST", { ...fields, deptId })).status).toBe(201);
  const imp = await admin.json(`/api/users/${user.id}/impersonate`, "POST");
  expect(imp.status).toBe(200);
  const session = createTestSession(h.app, imp.headers.getSetCookie());
  for (const response of [
    await session.json(path, "POST", fields),
    await session.json(base, "PUT", fields),
    await session.json(base, "DELETE"),
    await session.json(base + "/search", "POST", { query: "test", topK: 1 }),
    await session.json(base + "/rebuild", "POST"),
    await session.json(base + "/documents", "POST", { fileIds: [1] }),
    await session.json(base + "/documents/1/retry", "POST"),
    await session.json(base + "/documents/1", "DELETE"),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
  }
});

it("fuses keyword and cosine ranks before Top-K and applies the cosine threshold", async ({
  onTestFinished,
}) => {
  onTestFinished(() => assign(assigned));
  const base = await create();
  await assign({ ...assigned, rerankModelId: null });
  const fileIds = [
    await upload("Vacation policy", "leave.txt"),
    await upload("Paid holiday", "holiday.txt"),
  ];
  expect((await admin.json(base + "/documents", "POST", { fileIds })).status).toBe(202);
  await expect
    .poll(async () => (await documents(base)).map((d) => d.status), { timeout: 12000 })
    .toEqual(["ready", "ready"]);
  const search = (minScore?: number) =>
    admin.json(base + "/search", "POST", { query: "Vacation", topK: 1, minScore });
  const result = await search();
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    rerankStatus: "disabled",
    hits: [
      {
        documentId: expect.any(Number),
        documentName: "leave.txt",
        content: "Vacation policy",
        location: { unit: "line", start: 1 },
        hybridScore: expect.closeTo(0.03252, 5),
        rerankScore: null,
      },
    ],
  });
  expect(await (await search(0.9)).json()).toMatchObject({ hits: [{ content: "Paid holiday" }] });
  expect(calls).toContain("Vacation");
});

it("reranks before truncation and returns the original ranks without upstream details on failure", async () => {
  const base = await create();
  const fileIds = [await upload("Vacation policy"), await upload("Paid holiday", "paid.txt")];
  await admin.json(base + "/documents", "POST", { fileIds });
  await expect
    .poll(async () => (await documents(base)).map((d) => d.status), { timeout: 12000 })
    .toEqual(["ready", "ready"]);
  const search = async (query: string, topK: number) =>
    await (await admin.json(base + "/search", "POST", { query, topK })).json();
  expect(await search("Vacation", 1)).toMatchObject({
    rerankStatus: "applied",
    hits: [{ content: "Paid holiday", rerankScore: 0.98 }],
  });
  const degraded = await search("outage", 2);
  expect(degraded).toMatchObject({
    rerankStatus: "degraded",
    hits: [
      { content: "Paid holiday", rerankScore: null },
      { content: "Vacation policy", rerankScore: null },
    ],
  });
  expect(JSON.stringify(degraded)).not.toContain("sk-knowledge-secret");
  expect(await search("timeout", 2)).toEqual(degraded);
  retireFileId = fileIds[1];
  try {
    expect(await search("withdraw", 2)).toMatchObject({ hits: [{ content: "Vacation policy" }] });
  } finally {
    retireFileId = undefined;
  }
});

const definitions = "/api/agents/definitions";
const definition = {
  name: "Handbook assistant",
  description: "",
  systemPrompt: "",
  status: "active",
  modelConfig: null,
  tools: [],
  skillIds: [],
  mcpServerIds: [],
  departmentAuditSkill: false,
  delegateAgentSlugs: [],
  maxDelegationDepth: 2,
  maxDelegationsPerRun: 5,
  allowedRoleIds: [],
};

it("limits Agent Definition choices and both sides of a binding change to the editor's scope", async () => {
  const participant = createAttachmentParticipantFactory(h, admin);
  const editor = await participant(
    "kbeditor",
    [
      PERMISSIONS.AGENT_DEFINITION_LIST,
      PERMISSIONS.AGENT_DEFINITION_CREATE,
      PERMISSIONS.AGENT_DEFINITION_UPDATE,
      PERMISSIONS.AGENT_KNOWLEDGE_LIST,
    ],
    "DEPT",
  );
  const other = await participant("kbother", [PERMISSIONS.AGENT_DEFINITION_CREATE], "DEPT");
  const base = await create();
  const id = baseId(base);
  const input = { ...definition, slug: "kb-editor", knowledgeBaseIds: [id] };
  expect((await other.session.json(definitions, "POST", input)).status).toBe(403);
  expect(
    (await other.session.json(base + "/search", "POST", { query: "query", topK: 1 })).status,
  ).toBe(403);
  expect(
    (await editor.session.json(definitions, "POST", { ...input, knowledgeBaseIds: [999999] }))
      .status,
  ).toBe(403);
  const options = async () =>
    (await (await editor.session.request(definitions + "/options")).json()) as {
      knowledgeBases: { id: number }[];
    };
  expect((await options()).knowledgeBases).toContainEqual({ id, name: fields.name });
  const result = await editor.session.json(definitions, "POST", input);
  expect(result.status).toBe(201);
  expect(await result.json()).toMatchObject({
    slug: input.slug,
    publishedVersion: { config: { knowledgeBaseIds: [id] } },
  });
  expect(
    (await admin.json(base, "PUT", { ...fields, allowedRoleIds: [other.roleId] })).status,
  ).toBe(200);
  expect((await options()).knowledgeBases).not.toContainEqual({ id, name: fields.name });
  expect(
    (
      await editor.session.json(definitions + "/kb-editor", "PUT", {
        ...definition,
        knowledgeBaseIds: [],
      })
    ).status,
  ).toBe(403);
  expect((await admin.request(base, { method: "DELETE" })).status).toBe(200);
  expect(await (await admin.request(definitions)).json()).toContainEqual(
    expect.objectContaining({
      slug: input.slug,
      publishedVersion: expect.objectContaining({
        config: expect.objectContaining({ knowledgeBaseIds: [id] }),
      }),
    }),
  );
});

it("omits the search tool without an embedding assignment even with a ready, authorized base", async ({
  onTestFinished,
}) => {
  await assign(null);
  onTestFinished(() => assign(assigned));
  const base = await create();
  const slug = "kb-unconfigured";
  const saved = await admin.json(definitions, "POST", {
    ...definition,
    slug,
    knowledgeBaseIds: [baseId(base)],
  });
  expect(saved.status).toBe(201);
  let names: string[] | undefined;
  adapter.setResponses([
    ({ request }) => {
      names = request.tools?.map((tool) => tool.name) ?? [];
      return { text: "No embeddings" };
    },
  ]);
  const response = await admin.json(
    "/api/agents/" + slug + "/chat",
    "POST",
    agentTurn("kb-unconfigured-thread", "kb-unconfigured-run"),
  );
  expect(await response.text()).toContain("RUN_FINISHED");
  expect(names).not.toContain("searchKnowledgeBase");
});

it("caps merged citations at the built-in Top-K and rechecks access for history", async () => {
  expect(await (await admin.request(path + "/options")).json()).toMatchObject({
    defaults: { retrievalTopK: 5, minScore: null },
  });
  const participant = createAttachmentParticipantFactory(h, admin);
  const reader = await participant(
    "kbchat",
    [PERMISSIONS.AGENT_CHAT, PERMISSIONS.AGENT_RUN_LIST],
    "DEPT",
  );
  const blocked = await participant(
    "kbblocked",
    [PERMISSIONS.AGENT_CHAT, PERMISSIONS.AGENT_RUN_LIST],
    "DEPT",
  );
  const bind = async (text: string, roleId: number) => {
    const base = await create();
    await admin.json(base, "PUT", { ...fields, allowedRoleIds: [roleId] });
    const fileId = await upload(text, text + ".txt");
    expect((await admin.json(base + "/documents", "POST", { fileIds: [fileId] })).status).toBe(202);
    await indexed(base);
    return baseId(base);
  };
  const visible = await bind("Leave entitlement", reader.roleId);
  const secondaries = [
    await bind("Other benefits 1", reader.roleId),
    await bind("Other benefits 2", reader.roleId),
    await bind("Other benefits 3", reader.roleId),
    await bind("Other benefits 4", reader.roleId),
    await bind("Other benefits 5", reader.roleId),
  ];
  const restricted = await bind("Confidential", blocked.roleId);
  await bind("Not selected", reader.roleId);
  const slug = "kb-chat";
  expect(
    (
      await admin.json(definitions, "POST", {
        ...definition,
        slug,
        knowledgeBaseIds: [visible, ...secondaries, restricted],
      })
    ).status,
  ).toBe(201);
  const url = "/api/agents/" + slug + "/chat";
  let names: string[] = [],
    modelInput = "";
  adapter.setResponses([
    ({ request }) => {
      names = request.tools?.map((tool) => tool.name) ?? [];
      return {
        toolCalls: [{ id: "kb-lookup", name: "searchKnowledgeBase", input: { query: "Leave" } }],
      };
    },
    ({ request }) => {
      modelInput = JSON.stringify(request.messages);
      return { text: "Answer" };
    },
  ]);
  const send = async (run: string) =>
    await (await reader.session.json(url, "POST", agentTurn("knowledge-thread", run))).text();
  const stream = await send("knowledge-run");
  const evidence = async (actor: TestSession) =>
    (await actor.request("/api/agent/runs/knowledge-run")).json();
  const citation = {
    knowledgeBaseId: visible,
    knowledgeBaseName: fields.name,
    documentName: "Leave entitlement.txt",
    location: expect.any(Object),
    ordinal: 1,
    toolCallId: "kb-lookup",
    agentSlug: slug,
    definitionVersionNumber: 1,
  };
  const readerEvidence = (await evidence(reader.session)) as {
    retrievals: unknown[];
    toolCalls: { outputSummary: { sourceCount: number } }[];
  };
  expect(readerEvidence.retrievals).toHaveLength(5);
  expect(readerEvidence).toMatchObject({
    retrievals: expect.arrayContaining([
      expect.objectContaining({
        ...citation,
        excerpt: "Leave entitlement",
        excerptRedacted: false,
      }),
    ]),
    toolCalls: [{ outputSummary: { sourceCount: 5 } }],
  });
  expect(names).toContain("searchKnowledgeBase");
  expect(stream).toContain("RUN_FINISHED");
  expect(stream).toContain("sources");
  expect(stream).toContain("Leave entitlement.txt");
  expect(modelInput).toContain("Leave entitlement");
  expect(modelInput).not.toMatch(/Confidential|Not selected/);
  const history = async () =>
    await (await reader.session.request(url + "?threadId=knowledge-thread")).text();
  const previous = await history();
  expect(previous).toContain("Leave entitlement.txt");
  expect(previous).toContain("hybridScore");
  expect(previous).toContain("rerankScore");
  expect(previous).toContain("location");
  expect(previous).not.toMatch(/Confidential|Not selected/);
  await expect
    .poll(() => h.db.select().from(schema.usageEvents), { timeout: 10000 })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: reader.id,
          deptId: fields.deptId,
          metricCode: "ai.tokens",
          quantity: 7n,
          estimatedCostMicroUsd: 2n,
          metadata: expect.objectContaining({
            activity: "knowledge.embed",
            modelId: assigned.embeddingModelId,
          }),
        }),
        expect.objectContaining({
          userId: reader.id,
          metricCode: "ai.requests",
          quantity: 1n,
          metadata: expect.objectContaining({ activity: "knowledge.rerank" }),
        }),
      ]),
    );
  const parent = "kb-parent";
  expect(
    (
      await admin.json(definitions, "POST", {
        ...definition,
        slug: parent,
        knowledgeBaseIds: [],
        delegateAgentSlugs: [slug],
      })
    ).status,
  ).toBe(201);
  adapter.setResponses([
    { toolCalls: [{ name: "delegate_kb_chat", input: { task: "Check handbook" } }] },
    { toolCalls: [{ id: "kb-lookup", name: "searchKnowledgeBase", input: { query: "Leave" } }] },
    { text: "Child reply" },
    { text: "Finished" },
  ]);
  const delegated = await reader.session.json(
    "/api/agents/" + parent + "/chat",
    "POST",
    agentTurn("delegated-thread", "delegated-run"),
  );
  expect(await delegated.text()).toContain("RUN_FINISHED");
  expect(
    await (await reader.session.request("/api/agent/runs/delegated-run")).json(),
  ).toMatchObject({
    toolCalls: [
      { kind: "delegation", sequence: 1 },
      { toolCallId: "kb-lookup", sequence: 2, delegationPath: [slug], agentSlug: slug },
    ],
    retrievals: expect.arrayContaining([
      expect.objectContaining({ ...citation, delegationPath: [slug], excerptRedacted: false }),
    ]),
  });
  for (const id of [visible, ...secondaries]) {
    expect(
      (await admin.json(path + "/" + id, "PUT", { ...fields, allowedRoleIds: [blocked.roleId] }))
        .status,
    ).toBe(200);
  }
  adapter.setResponses([
    ({ request }) => {
      names = request.tools?.map((tool) => tool.name) ?? [];
      modelInput = JSON.stringify(request.messages);
      return { text: "No access" };
    },
  ]);
  expect(await send("withdrawn-run")).toContain("No access");
  expect(names).not.toContain("searchKnowledgeBase");
  expect(modelInput).not.toContain("Leave entitlement");
  expect(await history()).not.toContain("Leave entitlement");
  const masked = {
    retrievals: expect.arrayContaining([
      expect.objectContaining({ ...citation, excerpt: null, excerptRedacted: true }),
    ]),
  };
  expect(await evidence(reader.session)).toMatchObject(masked);
  expect(await evidence(blocked.session)).toMatchObject({
    retrievals: expect.arrayContaining([
      expect.objectContaining({
        ...citation,
        excerpt: "Leave entitlement",
        excerptRedacted: false,
      }),
    ]),
  });
  expect((await admin.json(path + "/" + visible, "DELETE")).status).toBe(200);
  expect(await evidence(blocked.session)).toMatchObject(masked);
  expect(await evidence(admin)).toMatchObject({
    retrievals: expect.arrayContaining([
      expect.objectContaining({
        ...citation,
        excerpt: "Leave entitlement",
        excerptRedacted: false,
      }),
    ]),
  });
});

it("withholds the in-flight search response when list permission is revoked during Rerank", async () => {
  const base = await create();
  const reader = await createAttachmentParticipantFactory(h, admin)(
    "kbrevoke",
    [PERMISSIONS.AGENT_KNOWLEDGE_LIST],
    "DEPT",
  );
  const fileId = await upload("Withdraw before delivery");
  expect((await admin.json(base + "/documents", "POST", { fileIds: [fileId] })).status).toBe(202);
  await indexed(base);
  revokeRoleId = reader.roleId;
  try {
    const result = await reader.session.json(base + "/search", "POST", {
      query: "revoke",
      topK: 1,
    });
    expect((await reader.session.request(path)).status).toBe(403);
    expect(result.status).toBe(403);
    expect(await result.text()).not.toContain("Withdraw before delivery");
  } finally {
    revokeRoleId = undefined;
  }
});

it("invalidates indexed bases only for changes to the active embedding target", async ({
  onTestFinished,
}) => {
  onTestFinished(() => assign(assigned));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const connection = {
    name: "Shared embeddings",
    provider: "custom",
    baseUrl,
    apiKey: "sk-knowledge-secret",
    accountId: "",
    gatewayId: "",
  };
  const embedding = {
    type: "embedding",
    enabled: true,
    displayName: "First",
    name: "first",
    supportsVision: false,
  };
  const register = async (body: object) => {
    const response = await admin.json(models, "POST", body);
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; connectionId: string };
  };
  const first = await register({ ...embedding, connection });
  const second = await register({ ...embedding, name: "second", connectionId: first.connectionId });
  await assign({ embeddingModelId: first.id, rerankModelId: null });
  const populated = await create();
  const empty = await create();
  const fileId = await upload("Indexed before the model edit");
  expect((await admin.json(populated + "/documents", "POST", { fileIds: [fileId] })).status).toBe(
    202,
  );
  await indexed(populated);
  const rename = (name: string, id = first.id) =>
    admin.json(models + "/" + id, "PUT", {
      ...embedding,
      name,
      displayName: "Label",
      connectionId: first.connectionId,
    });
  const update = (url: string) =>
    admin.json(models + "/connections/" + first.connectionId, "PUT", {
      ...connection,
      baseUrl: url,
      apiKey: "rotated-key",
    });
  expect((await rename("second-v2", second.id)).status).toBe(200);
  expect((await rename("first")).status).toBe(200);
  expect(await baseStates(populated, empty)).toEqual(["ready", "ready"]);
  expect((await rename("first-v2")).status).toBe(200);
  expect(await baseStates(populated, empty)).toEqual(["needs_reindex", "ready"]);
  expect((await admin.json(populated + "/rebuild", "POST")).status).toBe(202);
  await indexed(populated);
  expect((await update(baseUrl)).status).toBe(200);
  expect(await baseStates(populated, empty)).toEqual(["ready", "ready"]);
  expect((await update(baseUrl + "/other")).status).toBe(200);
  expect(await baseStates(populated, empty)).toEqual(["needs_reindex", "ready"]);
});

it("lists published and draft Agent Definition bindings per Knowledge Base while enforcing Role visibility", async () => {
  const participant = createAttachmentParticipantFactory(h, admin);
  const reader = await participant("kbbindreader", [PERMISSIONS.AGENT_KNOWLEDGE_LIST], "DEPT");
  const restricted = await participant("kbbindonly", [PERMISSIONS.AGENT_KNOWLEDGE_LIST], "DEPT");
  const base = await create();
  const id = baseId(base);

  const listBindings = async (session: typeof admin) => {
    const response = await session.request(path);
    expect(response.status).toBe(200);
    const items = (await response.json()) as {
      id: number;
      boundAgents: { slug: string; name: string; published: boolean; draft: boolean }[];
    }[];
    return items.find((item) => item.id === id)?.boundAgents;
  };

  expect(await listBindings(admin)).toEqual([]);

  const publicSlug = "kb-bind-public";
  const publicConfig = {
    ...definition,
    name: "Public assistant",
    knowledgeBaseIds: [id],
    allowedRoleIds: [],
  };
  expect(
    (await admin.json(definitions, "POST", { ...publicConfig, slug: publicSlug, mode: "draft" }))
      .status,
  ).toBe(201);
  expect(await listBindings(admin)).toEqual([
    { slug: publicSlug, name: "Public assistant", published: false, draft: true },
  ]);

  expect((await admin.json(`${definitions}/${publicSlug}/publish`, "POST", {})).status).toBe(200);
  expect(await listBindings(admin)).toEqual([
    { slug: publicSlug, name: "Public assistant", published: true, draft: false },
  ]);

  expect(
    (await admin.json(`${definitions}/${publicSlug}`, "PUT", { ...publicConfig, mode: "draft" }))
      .status,
  ).toBe(200);
  expect(await listBindings(admin)).toEqual([
    { slug: publicSlug, name: "Public assistant", published: true, draft: true },
  ]);

  const restrictedSlug = "kb-bind-restricted";
  expect(
    (
      await admin.json(definitions, "POST", {
        ...definition,
        slug: restrictedSlug,
        name: "Restricted assistant",
        knowledgeBaseIds: [id],
        allowedRoleIds: [restricted.roleId],
      })
    ).status,
  ).toBe(201);

  const both = [
    { slug: publicSlug, name: "Public assistant", published: true, draft: true },
    { slug: restrictedSlug, name: "Restricted assistant", published: true, draft: false },
  ];
  expect(await listBindings(admin)).toEqual(both);
  expect(await listBindings(restricted.session)).toEqual(both);
  expect(await listBindings(reader.session)).toEqual([
    { slug: publicSlug, name: "Public assistant", published: true, draft: true },
  ]);

  expect(
    (
      await admin.json(`${definitions}/${publicSlug}`, "PUT", {
        ...publicConfig,
        knowledgeBaseIds: [],
      })
    ).status,
  ).toBe(200);
  expect(await listBindings(reader.session)).toEqual([]);
  expect(await listBindings(admin)).toEqual([
    { slug: restrictedSlug, name: "Restricted assistant", published: true, draft: false },
  ]);
});

it("enforces governable Role visibility in options and governance boundaries on save", async () => {
  const participant = createAttachmentParticipantFactory(h, admin);
  const editor = await participant(
    "kbrolegov",
    [
      PERMISSIONS.AGENT_KNOWLEDGE_LIST,
      PERMISSIONS.AGENT_KNOWLEDGE_CREATE,
      PERMISSIONS.AGENT_KNOWLEDGE_UPDATE,
      PERMISSIONS.AGENT_DEFINITION_LIST,
    ],
    "DEPT",
  );
  const superAdminRoleId = h.seeded!.superAdminRole.id;

  const kbOptions = (await (await editor.session.request(path + "/options")).json()) as {
    departments: { id: number; name: string }[];
    roles: { id: number; name: string }[];
  };
  expect(kbOptions.roles.some((role) => role.id === superAdminRoleId)).toBe(false);

  const defOptions = (await (
    await editor.session.request("/api/agents/definitions/options")
  ).json()) as {
    roles: { id: number; name: string }[];
  };
  expect(defOptions.roles.some((role) => role.id === superAdminRoleId)).toBe(false);

  const forbiddenCreate = await editor.session.json(path, "POST", {
    name: "Escalation attempt",
    description: "",
    deptId: kbOptions.departments[0]!.id,
    allowedRoleIds: [editor.roleId, superAdminRoleId],
  });
  expect(forbiddenCreate.status).toBe(403);
});
