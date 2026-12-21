import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { createContainerGateway } from "@tenson/agent/code-mode";

import { dockerExecutor } from "./docker.ts";
import { createGateway } from "./gateway.ts";
import { parseJob } from "./protocol.ts";

void test(
  "real Docker runs offline Skill charts and JavaScript and kills expired jobs",
  { skip: process.env.SANDBOX_DOCKER_CONTRACT_TEST !== "1" },
  async (t) => {
    const executor = dockerExecutor();
    const server = createGateway("contract", executor);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server[Symbol.asyncDispose]());
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const client = createContainerGateway({
      fetch,
      endpoint: "http://127.0.0.1:" + addr.port,
      credential: "contract",
    });
    assert.equal((await client.probe!()).ok, true);
    const limits = {
      cpuLimit: 1,
      memoryMb: 512,
      diskMb: 64,
      timeoutMs: 20000,
      maxOutputBytes: 1024,
      networkEnabled: false,
    } as const;
    const entryPath = "skill/scripts/chart.py";
    const code = `import os, socket, pathlib
import matplotlib.pyplot as plt
assert os.getuid() == 65532 and 'SANDBOX_GATEWAY_TOKEN' not in os.environ
assert socket.if_nameindex() == [(1, 'lo')]
assert pathlib.Path('inputs/a').read_text() == '42'
for path in [__file__, 'inputs/a', '/workspace/new']:
    try: open(path, 'w')
    except OSError: pass
    else: raise AssertionError(path)
plt.plot([1,2])
plt.savefig('outputs/chart.png')
`;
    const chart = await client.run({
      language: "python",
      entryPath,
      inputFiles: [
        { path: entryPath, content: Buffer.from(code) },
        { path: "inputs/a", content: Buffer.from("42") },
      ],
      limits,
    });
    assert.ok(chart.ok, JSON.stringify(chart).slice(0, 500));
    assert.equal(chart.outputFiles[0]?.mimeType, "image/png");
    assert.equal(
      Buffer.from(chart.outputFiles[0]!.content).toString("hex", 0, 8),
      "89504e470d0a1a0a",
    );
    const result = await client.run({
      language: "javascript",
      code: "console.log('x'.repeat(2000000));process.exitCode=7",
      inputFiles: [],
      limits,
    });
    assert.equal(result.exitCode, 7);
    assert.equal(result.stdout.length, 1024);
    assert.equal(result.metrics.truncatedStdout, true);
    const timeout = await executor.run(
      parseJob({
        language: "python",
        code: "import time; time.sleep(15)",
        network: "none",
        inputFiles: [],
        limits: { ...limits, timeoutMs: 1500 },
      }),
      new AbortController().signal,
    );
    assert.equal(timeout.timedOut, true);
    assert.equal(timeout.exitCode, null);
    assert.ok(timeout.metrics.durationMs < 8000);
  },
);
