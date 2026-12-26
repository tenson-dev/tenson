import {
  createContainerGateway,
  createRemoteSandbox,
  isolatedRunner,
  type SandboxRunRequest,
} from "@tenson/agent/code-mode";
import { expect, it } from "vitest";

const request: SandboxRunRequest = {
  language: "python",
  code: "print('你好')",
  inputFiles: [{ path: "inputs/data.txt", content: Uint8Array.of(97) }],
  limits: {
    cpuLimit: 1,
    memoryMb: 256,
    diskMb: 64,
    timeoutMs: 1000,
    maxOutputBytes: 5,
    networkEnabled: false,
  },
};
const reply = {
  ok: true,
  exitCode: 0,
  timedOut: false,
  stdout: "你好",
  stderr: "abcd",
  outputFiles: [],
  metrics: { durationMs: 10, peakMemoryMb: 2 },
};
it("sends read-only bytes and offline limits to the remote sandbox and caps combined UTF-8 output", async () => {
  let sent, auth;
  const runner = createRemoteSandbox({
    endpoint: "https://sandbox.example",
    credential: "secret",
    fetch: async (_, init) => {
      sent = JSON.parse(init?.body as string);
      auth = new Headers(init?.headers).get("authorization");
      return Response.json(reply);
    },
  });
  const result = await runner.run(request);
  expect(auth).toBe("Bearer secret");
  expect(sent).toMatchObject({
    inputFiles: [{ path: "inputs/data.txt", content: "YQ==", readOnly: true }],
    limits: request.limits,
  });
  expect(result).toMatchObject({
    ok: true,
    stdout: "你",
    stderr: "ab",
    metrics: { outputBytes: 5, truncatedStdout: true, truncatedStderr: true, peakMemoryMb: 2 },
  });
});
it("refuses traversal and link entries on either side of the boundary", async () => {
  const runner = createRemoteSandbox({
    endpoint: "https://sandbox.example",
    fetch: async () =>
      Response.json({
        ...reply,
        outputFiles: [
          {
            path: "chart.txt",
            content: "YQ==",
            sizeBytes: 1,
            mimeType: "text/plain",
            symlink: "outside",
          },
        ],
      }),
  });
  for (const path of ["a/../b", "/b", "a\\b", "a\0b", "C:/b", "./b", "a//b"]) {
    await expect(
      runner.run({ ...request, inputFiles: [{ path, content: Uint8Array.of() }] }),
    ).rejects.toThrow("Invalid sandbox");
  }
  expect((await runner.run(request)).ok).toBe(false);
});
it("discards link entries even from an injected runner", async () => {
  const link = {
    path: "a.txt",
    mimeType: "text/plain",
    sizeBytes: 1,
    content: Uint8Array.of(97),
    symlink: "outside",
  };
  const runner = isolatedRunner({
    run: async () => ({
      ...reply,
      outputFiles: [link],
      metrics: { ...reply.metrics, outputBytes: 0, truncatedStdout: false, truncatedStderr: false },
    }),
  });
  expect(await runner.run(request)).toMatchObject({ ok: false, outputFiles: [] });
});
it("probes the container gateway and requests an offline container with mounted entry and caps", async () => {
  let sent;
  const runner = createContainerGateway({
    endpoint: "https://gateway.example",
    fetch: async (url, init) => {
      if (typeof url === "string" && url.endsWith("/probe"))
        return Response.json({ ok: true, runtimeVersion: "1.2" });
      sent = JSON.parse(init?.body as string);
      return Response.json({
        ...reply,
        outputFiles: [{ path: "chart.txt", content: "YQ==", sizeBytes: 1, mimeType: "text/plain" }],
      });
    },
  });
  expect(await runner.probe?.()).toMatchObject({ ok: true, runtimeVersion: "1.2" });
  const result = await runner.run({
    language: "javascript",
    entryPath: "index.js",
    limits: request.limits,
    inputFiles: [{ path: "index.js", content: Uint8Array.of(97) }],
  });
  expect(sent).toMatchObject({ entryPath: "index.js", network: "none", limits: request.limits });
  expect(result.outputFiles[0]?.content[0]).toBe(97);
});
it("returns a timeout even when an external operation ignores cancellation", async () => {
  const runner = createRemoteSandbox({
    endpoint: "https://sandbox.example",
    fetch: () => new Promise<Response>(() => {}),
  });
  const result = await runner.run({ ...request, limits: { ...request.limits, timeoutMs: 15 } });
  expect(result).toMatchObject({ timedOut: true, ok: false, outputFiles: [] });
}, 800);
