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
import { createAttachmentParticipantFactory } from "../support/file-upload";
import {
  createTestSession,
  createApiTestHarness,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";
import { createInMemoryObjectStorageClient } from "../support/in-memory-object-storage";
import { samplePdf } from "../support/pdf";

const path = "/api/agents/knowledge";
const models = "/api/agents/models";
let h: ApiTestHarness, admin: TestSession;
const calls: string[] = [];
let fail = false;
const server = createServer((req, res) => {
  void json(req)
    .then(async (payload) => {
      const { input } = payload as { input: string[] };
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
          data: input.map((_, index) => ({ embedding: [1, 2, 3], index })),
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
  embeddingModelId: "",
  rerankModelId: "",
  chunkSize: 64,
  chunkOverlap: 8,
};
let connectionId: string;
async function model(name: string, type: string) {
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await admin.json(models, "POST", {
    name,
    type,
    enabled: true,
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
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  h = await createApiTestHarness({
    seed: true,
    agent: { adapter: fakeText() },
    objectStorage: createInMemoryObjectStorageClient(),
    modelAllowedHosts: [`127.0.0.1:${(server.address() as AddressInfo).port}`],
    rateLimit: { mutation: { windowMs: 60000, max: 150 } },
  });
  admin = await h.signIn("admin", "Admin123!");
  fields.deptId = h.seeded!.rootDepartment.id;
  fields.embeddingModelId = await model("embed", "embedding");
  fields.rerankModelId = await model("rank", "rerank");
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
});
afterAll(async () => {
  await h?.dispose();
  await server[Symbol.asyncDispose]();
});
async function create() {
  const r = await admin.json(path, "POST", fields);
  expect(r.status).toBe(201);
  return path + "/" + ((await r.json()) as { id: number }).id;
}
it("audits Knowledge Base changes and protects both bound models until deletion", async () => {
  const base = await create();
  expect(await (await admin.request(path)).json()).toContainEqual(
    expect.objectContaining({ ...fields, status: "ready" }),
  );
  for (const [id, type, name] of [
    [fields.embeddingModelId, "embedding", "embed"],
    [fields.rerankModelId, "rerank", "rank"],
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
  expect((await admin.request(base, { method: "DELETE" })).status).toBe(200);
  expect(await (await admin.request(path)).json()).toEqual([]);
  const logs = await h.db.select().from(schema.sysAuditLogs);
  expect(logs).toContainEqual(
    expect.objectContaining({
      action: "agent:knowledge:create",
      payload: expect.objectContaining({ after: expect.objectContaining({ name: fields.name }) }),
    }),
  );
});

async function upload(contents: string | Buffer, name = "guide.txt", mimeType = "text/plain") {
  const body = Buffer.from(contents);
  const signed = await admin.json("/api/files/presign-upload", "POST", {
    fileName: name,
    mimeType,
    bizType: "standalone",
    sizeBytes: body.length,
  });
  expect(signed.status).toBe(201);
  const { fileId, uploadUrl } = (await signed.json()) as { fileId: number; uploadUrl: string };
  const key = decodeURIComponent(new URL(uploadUrl).pathname.split("/").slice(2).join("/"));
  await h.objectStorage.putObject({ key, body, contentType: mimeType });
  expect((await admin.json(`/api/files/${fileId}/confirm`, "POST")).status).toBe(200);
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

it("indexes a batch of managed Files, meters the upstream and revokes chunks with the original", async () => {
  const base = await create();
  const first = await upload("A".repeat(56) + "boundary" + "B".repeat(10));
  const second = await upload("# Guide", "guide.md");
  const target = base + "/documents";
  expect((await admin.json(target, "POST", { fileIds: [first, second] })).status).toBe(202);
  await expect
    .poll(async () => (await documents(base)).map((d) => d.status), { timeout: 12000 })
    .toEqual(["ready", "ready"]);
  const doc = (await documents(base)).find((d) => d.chunkCount === 2)!;
  expect(doc.embeddingFingerprint).toBeTruthy();
  expect(calls).toContain("boundaryBBBBBBBBBB");
  const matching = await h.pool.query(
    "SELECT vector_dims(embedding) AS dims FROM agent_knowledge_chunks WHERE document_id=$1 AND search @@ plainto_tsquery('simple', $2)",
    [doc.id, "boundaryBBBBBBBBBB"],
  );
  expect(matching.rows).toEqual([{ dims: 3 }]);
  expect((await admin.request("/api/files/" + first, { method: "DELETE" })).status).toBe(409);
  const preview = target + "/" + doc.id + "/chunks?page=2&pageSize=1";
  expect(await (await admin.request(preview)).json()).toMatchObject({
    total: 2,
    items: [{ ordinal: 2, content: "boundaryBBBBBBBBBB", location: { unit: "line", start: 1 } }],
  });
  await expect
    .poll(() => h.db.select().from(schema.usageEvents), { timeout: 10000 })
    .toContainEqual(
      expect.objectContaining({ deptId: fields.deptId, metricCode: "ai.tokens", quantity: 7n }),
    );
  await h.pool.query("update sys_files set status='quarantined' where id=$1", [first]);
  expect((await admin.request(preview)).status).toBe(404);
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

it("redacts failures, retries and requires a fresh space when switching models", async () => {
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
  const next = { ...fields, embeddingModelId: await model("other", "embedding") };
  expect((await admin.json(base, "PUT", next)).status).toBe(200);
  expect(await (await admin.request(path)).json()).toContainEqual(
    expect.objectContaining({ status: "needs_reindex" }),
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
  expect(
    (await reader.session.json(base + "/documents", "POST", { fileIds: [fileId] })).status,
  ).toBe(403);
  expect((await reader.session.request(base + "/documents")).status).toBe(200);
  expect((await admin.json(base, "PUT", { ...fields, allowedRoleIds: [self.roleId] })).status).toBe(
    200,
  );
  expect((await reader.session.request(base + "/documents")).status).toBe(404);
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
    { items: [{ content: "Cost", location: { sheet: "Items", start: 1 } }] },
    { items: [{ content: "Terms", location: { unit: "paragraph" } }] },
    { items: [{ content: "中文测试2", location: { unit: "page", start: 2 } }] },
  ]);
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
    await session.json(base + "/rebuild", "POST"),
    await session.json(base + "/documents", "POST", { fileIds: [1] }),
    await session.json(base + "/documents/1/retry", "POST"),
    await session.json(base + "/documents/1", "DELETE"),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
  }
});
