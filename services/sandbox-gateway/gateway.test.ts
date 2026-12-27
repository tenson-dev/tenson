import assert from "node:assert/strict";
import { once } from "node:events";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { test, type TestContext } from "node:test";

import { createGateway } from "./gateway.ts";

const token = "test-token";
async function listen(t: TestContext, server: ReturnType<typeof createGateway>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server[Symbol.asyncDispose]());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return "http://127.0.0.1:" + address.port;
}

void test("both endpoints require a configured Bearer credential", async (t) => {
  const executor = {
    probe: async () => "29.0",
    run: async () => {
      throw new Error("unexpected execution");
    },
  };
  for (const missing of [undefined, "", " "])
    assert.throws(() => createGateway(missing, executor), /TOKEN/);
  const url = await listen(t, createGateway(token, executor));
  for (const route of ["/probe", "/run"]) {
    for (const authorization of ["", "Bearer test-tokEn", "Bearer x", "Basic test-token"]) {
      const res = await fetch(url + route, { method: "POST", headers: { authorization } });
      assert.equal(res.status, 401);
    }
  }
  const res = await fetch(url + "/probe", {
    method: "POST",
    headers: { authorization: "Bearer " + token },
  });
  assert.deepEqual(await res.json(), { ok: true, runtimeVersion: "29.0" });
});

const limits = {
  cpuLimit: 1,
  memoryMb: 256,
  diskMb: 128,
  timeoutMs: 10000,
  maxOutputBytes: 16384,
  networkEnabled: false,
} as const;
const job = {
  language: "python",
  code: "print(1)",
  inputFiles: [],
  limits,
  network: "none",
} as const;
function post(url: string, body: unknown) {
  return fetch(url + "/run", {
    method: "POST",
    headers: { authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });
}
void test("rejects invalid execution requests before allocating a job", async (t) => {
  const url = await listen(
    t,
    createGateway(token, {
      probe: async () => "v1",
      run: async () => {
        throw new Error("invalid job");
      },
    }),
  );
  const files = (...paths: string[]) => paths.map((path) => ({ path, content: "YQ==" }));
  for (const patch of [
    { network: "bridge" },
    { language: "bash" },
    { code: "" },
    { extra: true },
    { entryPath: "script.py", inputFiles: files("script.py") },
    { code: undefined, entryPath: "missing" },
    { code: undefined },
    { inputFiles: null },
    ...[
      { memoryMb: 31 },
      { cpuLimit: 9 },
      { diskMb: 0 },
      { timeoutMs: 120001 },
      { maxOutputBytes: 1.5 },
      { networkEnabled: true },
      { runtime: "runsc" },
    ].map((values) => ({ limits: { ...limits, ...values } })),
    ...[
      "a/../b",
      "./x",
      "/x",
      "a\\b",
      "x:y",
      "x\0",
      "a//b",
      "outputs",
      "outputs/a",
      ".runner.py",
      ".runner.js",
    ].map((path) => ({ inputFiles: files(path) })),
    { inputFiles: files("a", "a") },
    { inputFiles: files("a/b", "a") },
    { inputFiles: [{ path: "a", content: "xx!" }] },
    { inputFiles: [{ path: "a", content: "", readOnly: false }] },
    {
      limits: { ...limits, diskMb: 1 },
      inputFiles: [{ path: "a", content: Buffer.alloc(1048577).toString("base64") }],
    },
  ])
    assert.equal((await post(url, { ...job, ...patch })).status, 400);
});

void test("oversized and concurrent requests are rejected and slots are released", async (t) => {
  const started = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const server = createGateway(
    token,
    {
      probe: async () => "v1",
      async run(job) {
        if (job.files[0]!.data.length > 512) throw new Error("oversize");
        started.resolve();
        await finished.promise;
        return { ok: true };
      },
    },
    { maxBytes: 512, concurrency: 1 },
  );
  const url = await listen(t, server);
  try {
    assert.equal((await post(url, { ...job, code: "a".repeat(513) })).status, 413);
    const first = post(url, job);
    await started.promise;
    const second = await post(url, job);
    assert.equal(second.status, 429);
    finished.resolve();
    assert.equal((await first).status, 200);
    assert.equal((await post(url, job)).status, 200);
  } finally {
    finished.resolve();
  }
});

void test("Agent container gateway probes and round trips a read-only Skill and binary artifact", async (t) => {
  const { createContainerGateway } = await import("@tenson/agent/code-mode");
  const url = await listen(
    t,
    createGateway(token, {
      probe: async () => "v".repeat(102),
      async run({ files, entry, language }) {
        assert.equal(language, "javascript");
        assert.equal(entry, "skill/scripts/report.js");
        assert.deepEqual(files, [{ path: entry, data: Buffer.from("console.log(42)") }]);
        return {
          ok: true,
          exitCode: 0,
          timedOut: false,
          stdout: "42",
          stderr: "",
          outputFiles: [
            { path: "chart.png", mimeType: "image/png", sizeBytes: 2, content: "AP8=" },
          ],
          metrics: { durationMs: 12, truncatedStdout: false, truncatedStderr: true },
        };
      },
    }),
  );
  const client = createContainerGateway({ endpoint: url + "/", credential: token, fetch });
  assert.equal((await client.probe!()).runtimeVersion, "v".repeat(100));
  const path = "skill/scripts/report.js";
  const result = await client.run({
    language: "javascript",
    entryPath: path,
    inputFiles: [{ path, content: Buffer.from("console.log(42)"), mimeType: "text/javascript" }],
    limits,
  });
  assert.equal(result.ok, true);
  assert.equal(result.stdout, "42");
  assert.deepEqual(result.outputFiles[0]?.content, Buffer.from([0, 255]));
  assert.deepEqual(result.metrics, {
    outputBytes: 2,
    durationMs: 12,
    truncatedStdout: false,
    truncatedStderr: true,
  });
});

void test("closing HTTP connections cancels running jobs", async (t) => {
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const server = createGateway(token, {
    probe: async () => "v1",
    async run(_job, signal) {
      started.resolve();
      signal.addEventListener("abort", () => stopped.resolve(), { once: true });
      await stopped.promise;
      throw new Error("disconnected");
    },
  });
  const url = await listen(t, server);
  const pending = assert.rejects(post(url, job));
  await started.promise;
  server.closeAllConnections();
  await Promise.all([pending, stopped.promise]);
});

void test("logs a bounded 503 diagnostic without executor or request contents", async (t) => {
  const write = t.mock.method(process.stderr, "write", () => true);
  const server = createGateway(token, {
    probe: async () => "v1",
    async run() {
      throw new Error(`${token}: ${job.code}`);
    },
  });
  const request = new IncomingMessage(new Socket());
  request.method = "POST";
  request.url = "/run";
  request.headers.authorization = "Bearer " + token;
  request.complete = true;
  request.push(Buffer.from(JSON.stringify(job)));
  request.push(null);
  const response = new ServerResponse(request);
  const body = Promise.withResolvers<string>();
  t.mock.method(response, "end", body.resolve);
  server.emit("request", request, response);
  assert.deepEqual(JSON.parse(await body.promise), { ok: false });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(
    write.mock.calls.map(({ arguments: args }) => args[0]),
    ["[sandbox-gateway] /run request failed (503)\n"],
  );
});
