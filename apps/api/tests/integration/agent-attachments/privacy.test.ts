import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import { trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import type { AgentScore } from "@workspace/agent/server";
import { fakeText } from "@workspace/agent/testing";
import { schema } from "@workspace/db";
import { AGENT_ATTACHMENT_UPLOAD_PERMISSIONS, PERMISSIONS } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { expect, vi } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import { createLogger } from "../../../src/lib/observability";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { uploadAgentDraft } from "../../support/agent-attachments";
import { agentTurn } from "../../support/agent-turn";
import { attachmentTest } from "../../support/attachments";
import { createAttachmentParticipantFactory } from "../../support/file-upload";
import { createApiTestHarness } from "../../support/harness";

attachmentTest(
  "discards an in-flight object read when the User loses download Permission",
  async ({ rustfs, onTestFinished }) => {
    const model = fakeText();
    const h = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
      agent: { adapter: model, sampleRate: 0 },
    });
    onTestFinished(h.dispose);
    const admin = await h.signIn("admin", "Admin123!");
    const participant = createAttachmentParticipantFactory(h, admin);
    const { session, roleId } = await participant("buyer", [
      ...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
    ]);
    const threadId = randomUUID();
    const runId = randomUUID();
    const draft = await uploadAgentDraft(session, threadId, "BidFromVendor", "private-bid.txt");
    expect((await draft.confirm()).status).toBe(200);
    const { sysAttachments, agentRuns } = schema;
    const references = () => h.db.$count(sysAttachments, eq(sysAttachments.fileId, draft.fileId));
    const read = h.objectStorage.readObject;
    // Allow preflight to succeed. Change Permission after the message has committed
    // and RustFS has accepted the read, before its bytes reach the provider.
    let revocation: Response | undefined;
    const storageRead = vi
      .spyOn(h.objectStorage, "readObject")
      .mockImplementation(async (...args) => {
        const stream = await read(...args);
        if (!revocation && (await references())) {
          revocation = await admin.json(`/api/roles/${roleId}`, "PATCH", {
            permissionCodes: [PERMISSIONS.AGENT_CHAT],
          });
        }
        return stream;
      });
    onTestFinished(() => storageRead.mockRestore());
    const path = "/api/agents/copilot/chat";
    const submission = await session.json(path, "POST", {
      ...agentTurn(threadId, runId),
      messages: [{ role: "user", id: randomUUID(), content: "Compare bids" }],
      forwardedProps: { attachmentIds: [draft.fileId] },
    });
    const events = await submission.text();
    expect(revocation?.status).toBe(200);
    expect(submission.status).toBe(200);
    expect(events).toContain("RUN_ERROR");
    expect(model.state.callCount).toBe(0);
    expect(events).not.toMatch(/BidFromVendor|private-bid|X-Amz-Signature/);
    await expect
      .poll(() =>
        h.db.select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.runId, runId)),
      )
      .toEqual([{ status: "failed" }]);
    expect(await references()).toBe(1);
    const history = await session.request(`${path}?threadId=${threadId}`);
    expect(history.status).toBe(200);
    const view = await history.json();
    expect(view).toMatchObject({
      activeRun: null,
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          metadata: { attachments: [{ unavailable: true }] },
        }),
      ]),
    });
    expect(JSON.stringify(view)).not.toMatch(/BidFromVendor|private-bid|fileId|X-Amz-Signature/);
  },
);

attachmentTest(
  "keeps attachment contents out of memory, sampled evaluation, audit and traces",
  async ({ rustfs, onTestFinished }) => {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    trace.setGlobalTracerProvider(provider);
    onTestFinished(async () => {
      trace.disable();
      await provider.shutdown();
    });

    const log: string[] = [];
    const scores: AgentScore[] = [];
    const model = fakeText();
    const h = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
      agent: {
        adapter: model,
        sampleRate: 1,
        publishScore: async (score) => {
          scores.push(score);
        },
      },
      logger: createLogger({
        serviceName: "attachment-privacy-test",
        level: "info",
        destination: new Writable({
          write(chunk, _encoding, callback) {
            log.push(chunk.toString("utf8"));
            callback();
          },
        }),
      }),
    });
    onTestFinished(h.dispose);
    await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
    const user = await h.signIn("admin", "Admin123!");
    const threadId = randomUUID();
    const runId = randomUUID();
    const filename = "order-13812348888.txt";
    const question = "Which order is open?";
    const marker = "OnlyForOrderReview";
    const draft = await uploadAgentDraft(user, threadId, marker + " 13812347777", filename);
    expect((await draft.confirm()).status).toBe(200);

    // The judge shares the test adapter. A non-quoting answer separates accidental
    // transfer of the attachment from text intentionally included in the reply.
    let generation = "";
    let evaluation = "";
    model.setResponses([
      ({ request }) => {
        generation = JSON.stringify(request.messages);
        return { text: "Order found." };
      },
      ({ request }) => {
        evaluation = JSON.stringify(request.messages);
        return { text: '{"relevance":true,"tool_selection":true}' };
      },
    ]);
    const path = "/api/agents/copilot/chat";
    const response = await user.json(path, "POST", {
      ...agentTurn(threadId, runId),
      messages: [{ id: randomUUID(), role: "user", content: question }],
      forwardedProps: { attachmentIds: [draft.fileId] },
    });
    expect(response.status).toBe(200);
    const stream = await response.text();
    expect(stream).toContain("RUN_FINISHED");
    expect(generation).toContain(marker);
    expect(generation).not.toMatch(/13812348888|13812347777|X-Amz-Signature/);
    await expect.poll(() => scores.map((score) => score.name)).toContain("relevance");
    expect(evaluation).toContain(question);
    await expect
      .poll(async () => (await user.request("/api/agents/memories")).json())
      .toEqual([expect.objectContaining({ text: question })]);
    const replay = await user.request(`${path}?runId=${runId}&offset=-1`);
    const replayEvents = await replay.text();
    expect(replayEvents).toContain("RUN_FINISHED");
    const { sysAuditLogs, agentMessages } = schema;
    const messages = await h.db
      .select({ value: agentMessages.value })
      .from(agentMessages)
      .where(eq(agentMessages.threadId, threadId));
    expect(JSON.stringify(messages)).toContain(filename);
    const audit = await h.db
      .select({ action: sysAuditLogs.action, payload: sysAuditLogs.payload })
      .from(sysAuditLogs);
    expect(audit.map((row) => row.action)).toEqual(
      expect.arrayContaining(["agent:attachment:presign-upload", "agent:attachment:read"]),
    );
    expect(log.join("")).toContain(path);
    const spans = exporter.getFinishedSpans().map(({ name, attributes, events, status }) => ({
      name,
      attributes,
      events,
      status,
    }));
    const traceId = exporter
      .getFinishedSpans()
      .find((span) => span.attributes["agent.run.id"] === runId)!
      .spanContext().traceId;
    expect(await h.db.select().from(schema.agentRuns)).toMatchObject([{ runId, traceId }]);
    expect(audit.find((row) => row.action === "agent:attachment:read")?.payload).toMatchObject({
      meta: { runId, traceId },
    });
    const secondary = JSON.stringify({ scores, evaluation, log, audit, spans });
    expect(secondary).not.toContain("13812348888");
    const retained = JSON.stringify({ stream, replayEvents, messages, secondary });
    expect(retained).not.toContain(marker);
    expect(retained).not.toMatch(/13812347777|X-Amz-Signature/);
  },
);
