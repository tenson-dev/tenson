import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { chat } from "@tanstack/ai";
import { expect, it, vi } from "vitest";

import { openInferenceMiddleware } from "../../src/server/observability/open-inference";
import { createScoreBridge } from "../../src/server/observability/score-bridge";
import { fakeText } from "../../src/testing";
import { transcription } from "../../src/transcription-activity";

it("exports run, model, usage and loaded Skill attributes without conversation content", async () => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  const span = provider.getTracer("test").startSpan("chat");
  const adapter = fakeText();
  adapter.setResponses([{ text: "private answer" }]);
  await chat({
    adapter,
    threadId: "thread",
    runId: "run",
    stream: false,
    messages: [{ role: "user", content: "private question" }],
    middleware: [
      {
        name: "progress",
        onConfig(ctx) {
          if (ctx.phase !== "beforeModel") return;
          for (const completed of [0, 1])
            ctx.emitActivity(transcription, "test-progress", {
              stage: "running",
              completed,
              total: 2,
              fileIndex: 1,
            });
        },
      },
      openInferenceMiddleware(span, "copilot", {
        available: new Set(["dept-audit-export", "other"]),
        loaded: new Set(["dept-audit-export"]),
      }),
    ],
  });
  span.end();
  expect(exporter.getFinishedSpans()[0]!.events.map((event) => event.name)).toEqual([
    "agent.transcription.first_activity",
    "agent.model.first_text",
  ]);
  const attributes = exporter.getFinishedSpans()[0]!.attributes;
  expect(attributes).toMatchObject({
    "openinference.span.kind": "AGENT",
    "agent.id": "copilot",
    "session.id": "thread",
    "agent.run.id": "run",
    "llm.model_name": adapter.model,
    "agent.skills": ["dept-audit-export"],
    "langfuse.observation.skills_available": JSON.stringify([
      { name: "dept-audit-export" },
      { name: "other" },
    ]),
    "langfuse.trace.tags": ["dept-audit-export"],
  });
  expect(attributes["llm.token_count.total"]).toBeGreaterThan(0);
  expect(JSON.stringify(attributes)).not.toContain("private");
  await provider.shutdown();
});

it("rejects score delivery on a non-2xx collector response so the queue can retry", async () => {
  const publish = createScoreBridge(
    { phoenix: { url: "https://px.test" } },
    vi.fn(),
    async () => new Response(null, { status: 503 }),
  );
  await expect(
    publish({
      agentId: "copilot",
      threadId: "thread",
      runId: "run",
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      name: "runtime_guard_pass",
      value: 1,
    }),
  ).rejects.toThrow(/503/);
});

it("correlates human annotations and scores with the exported span, or only logs locally", async () => {
  const sent: Request[] = [];
  const send: typeof fetch = async (url, init) => {
    sent.push(new Request(url, init));
    return new Response(null, { status: 200 });
  };
  const log = vi.fn();
  const score = {
    runId: "run",
    threadId: "thread",
    agentId: "copilot",
    traceId: "a".repeat(32),
    spanId: "b".repeat(16),
    name: "feedback" as const,
    value: 0,
    tags: ["incorrect"],
    comment: "Wrong date",
  };
  await createScoreBridge({}, log, send)(score);
  expect(log).toHaveBeenCalledWith(score);
  expect(sent).toHaveLength(0);
  await createScoreBridge(
    {
      phoenix: { url: "https://px.test", authorization: "Bearer test" },
      langfuse: { url: "https://lf.test", authorization: "Basic test" },
    },
    log,
    send,
  )(score);
  expect(sent).toHaveLength(2);
  const px = sent.find((r) => r.url === "https://px.test/v1/span_annotations?sync=true")!;
  const lf = sent.find((r) => r.url === "https://lf.test/api/public/scores")!;
  expect(px.headers.get("authorization")).toBe("Bearer test");
  expect(lf.headers.get("authorization")).toBe("Basic test");
  expect(await px.json()).toMatchObject({
    data: [
      {
        span_id: score.spanId,
        annotator_kind: "HUMAN",
        result: { score: 0, explanation: "Wrong date" },
        metadata: { tags: ["incorrect"] },
      },
    ],
  });
  expect(await lf.json()).toMatchObject({
    traceId: score.traceId,
    observationId: score.spanId,
    name: "feedback",
    value: 0,
    comment: "Wrong date",
    metadata: { tags: ["incorrect"] },
  });
});
