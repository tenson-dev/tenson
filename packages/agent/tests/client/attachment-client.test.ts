import { afterEach, expect, it, vi } from "vitest";

import { createAgentClient, type UIMessage } from "../../src/client";

afterEach(() => vi.unstubAllGlobals());

const threadId = crypto.randomUUID();
const runId = crypto.randomUUID();
const id = crypto.randomUUID();
const current: UIMessage = {
  id,
  role: "user",
  parts: [{ type: "text", content: "read this" }],
  metadata: { attachments: [{ fileId: 2, previewUrl: "TEMP" }] },
};
const history: UIMessage[] = [
  {
    id: "past",
    role: "user",
    parts: [{ type: "text", content: "OLD" }],
    metadata: { attachments: [{ filename: "private.txt" }] },
  },
  { id: "past-answer", role: "assistant", parts: [{ type: "text", content: "SECRET" }] },
  current,
];
async function drain(stream: AsyncIterable<unknown>) {
  for await (const event of stream) expect(event).toBeDefined();
}
const client = () => createAgentClient({ baseUrl: "https://example.test", agentId: "copilot" });
function finish() {
  return new Response(`data: ${JSON.stringify({ type: "RUN_FINISHED", threadId, runId })}\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

it("sends only this question and the one-shot ordered IDs, without display metadata or previous messages", async () => {
  const bodies: unknown[] = [];
  const send: typeof fetch = async (url, init) => {
    bodies.push(await new Request(url, init).json());
    return finish();
  };
  vi.stubGlobal("fetch", send);
  const { connection } = client();
  await drain(
    connection.connect(history, { attachmentIds: [2, 1] }, undefined, { threadId, runId }),
  );
  await drain(connection.connect(history, undefined, undefined, { threadId, runId: "next" }));
  const messages = [{ id, role: "user", content: "read this" }];
  expect(bodies).toMatchObject([
    { messages, forwardedProps: { attachmentIds: [2, 1] } },
    { messages, forwardedProps: {} },
  ]);
  expect(JSON.stringify(bodies)).not.toMatch(/OLD|SECRET|TEMP|private.txt|metadata/);
  expect(JSON.stringify(bodies[1])).not.toContain("attachmentIds");
});

it("recognizes a lost accepted response by the original user message before attempting another send", async () => {
  const attempts: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    attempts.push(init.method ?? "GET");
    if (init.method === "POST") throw new Error("Lost response");
    return Response.json({ messages: [current], activeRun: { runId } });
  });
  const { connection, submitAttachments } = client();
  const send = () =>
    drain(connection.connect(history, { attachmentIds: [2] }, undefined, { threadId, runId }));
  expect(await submitAttachments(threadId, id, send)).toEqual({
    accepted: true,
    reconstruct: true,
  });
  expect(attempts).toEqual(["POST", "GET"]);
});

it("propagates controlled failure details and Retry-After without an extra submission", async () => {
  const calls: RequestInit[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    calls.push(init);
    return Response.json(
      {
        invalidAttachments: [{ fileId: 2, code: "UNAVAILABLE", filename: "hidden" }],
        extra: "unsafe",
      },
      { status: 403, headers: { "Retry-After": "13" } },
    );
  });
  const { connection, submitAttachments } = client();
  const send = () =>
    drain(connection.connect(history, { attachmentIds: [2] }, undefined, { threadId, runId }));
  expect(await submitAttachments(threadId, id, send)).toEqual({
    accepted: false,
    status: 403,
    retryAfter: "13",
    details: { invalidAttachments: [{ fileId: 2, code: "UNAVAILABLE" }] },
  });
  expect(calls).toHaveLength(1);
});

it("accepts a matching 409 receipt without replaying a single attachment or following a changed message ID", async () => {
  const reply = (messageId: string) =>
    Response.json(
      {
        reasonCode: "MESSAGE_ALREADY_COMMITTED",
        messageId,
        runId,
      },
      { status: 409 },
    );
  const post = vi
    .fn()
    .mockResolvedValueOnce(reply(id))
    .mockResolvedValueOnce(reply(crypto.randomUUID()));
  vi.stubGlobal("fetch", post);
  const { connection, submitAttachments } = client();
  const send = () =>
    drain(connection.connect(history, { attachmentIds: [2] }, undefined, { threadId, runId }));
  expect(await submitAttachments(threadId, id, send)).toEqual({
    accepted: true,
    reconstruct: true,
  });
  expect(await submitAttachments(threadId, id, send)).toMatchObject({
    accepted: false,
    status: 409,
  });
  expect(post).toHaveBeenCalledTimes(2);
});

it("acknowledges the POST while the response stream is still open", async () => {
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  vi.stubGlobal(
    "fetch",
    async () => new Response(stream.readable, { headers: { "Content-Type": "text/event-stream" } }),
  );
  const { connection, submitAttachments } = client();
  let settled = false;
  const send = () =>
    drain(
      connection.connect(history, { attachmentIds: [2] }, undefined, { threadId, runId }),
    ).finally(() => {
      settled = true;
    });
  const receipt = await submitAttachments(threadId, id, send);
  expect(receipt).toEqual({ accepted: true, reconstruct: false });
  expect(settled).toBe(false);
  const writer = stream.writable.getWriter();
  await writer.write(new TextEncoder().encode(await finish().text()));
  await writer.close();
  await vi.waitFor(() => expect(settled).toBe(true));
});

it("tracks plain message and retry submissions through the same receipt state machine without extra hydrate calls", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ reasonCode: "APPROVAL_BOUNDARY_CONFLICT" }, { status: 409 }),
    )
    .mockResolvedValueOnce(finish());
  vi.stubGlobal("fetch", fetchMock);
  const { connection, submitMessage, submitRetry } = client();

  const rejected = await submitRetry(id, () =>
    drain(
      connection.connect(history, { action: "regenerate", targetMessageId: id }, undefined, {
        threadId,
        runId,
      }),
    ),
  );
  expect(rejected).toEqual({
    accepted: false,
    status: 409,
    retryAfter: undefined,
    details: { reasonCode: "APPROVAL_BOUNDARY_CONFLICT" },
  });

  const accepted = await submitMessage(id, () =>
    drain(connection.connect(history, undefined, undefined, { threadId, runId: "next" })),
  );
  expect(accepted).toEqual({ accepted: true, reconstruct: false });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
