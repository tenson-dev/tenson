import assert from "node:assert/strict";
import { test } from "node:test";

import { createArgs } from "./docker.ts";
import { parseJob } from "./protocol.ts";

const limits = {
  cpuLimit: 0.5,
  memoryMb: 256,
  diskMb: 64,
  timeoutMs: 100,
  maxOutputBytes: 123,
  networkEnabled: false,
} as const;
const job = parseJob({
  language: "javascript",
  code: "console.log(42)",
  network: "none",
  inputFiles: [],
  limits,
});
void test("only the hardened, offline runner receives the read-only job", () => {
  const args = createArgs("job", "/jobs/a", job, { image: "runner", runtime: "runsc" });
  for (const flag of [
    "--rm",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--user=65532:65532",
    "--cpus=0.5",
    "--memory=256m",
    "--memory-swap=256m",
    "--pids-limit=64",
    "--runtime=runsc",
    "/jobs/a:/workspace:ro",
    "--tmpfs=/tmp:rw,noexec,nosuid,size=64m",
  ])
    assert.ok(args.includes(flag), flag);
  assert.ok(!args.some((arg) => arg.includes("console.log")));
  assert.throws(() =>
    createArgs("job", "/jobs/a", job, { image: "runner", runtime: "--privileged" }),
  );
  assert.ok(
    !createArgs("job", "/jobs/a", job, { image: "runner" }).some((arg) =>
      arg.startsWith("--runtime="),
    ),
  );
});

void test("deadline and disconnect remove the created container and its private job directory", async () => {
  const { dockerExecutor } = await import("./docker.ts");
  const { stat, readFile } = await import("node:fs/promises");
  for (const abort of [false, true]) {
    const controller = new AbortController();
    let dir = "";
    let removed = false;
    const executor = dockerExecutor(async (args, signal) => {
      if (args[0] === "create") {
        dir = args[args.indexOf("-v") + 1]!.split(":")[0]!;
        assert.equal(await readFile(dir + "/.runner.js", "utf8"), "console.log(42)");
        return "id";
      }
      if (args[0] === "rm") {
        assert.deepEqual(args, ["rm", "-f", "id"]);
        removed = true;
        return "id";
      }
      if (abort) controller.abort();
      await new Promise<void>((resolve) => {
        if (signal!.aborted) resolve();
        else signal!.addEventListener("abort", () => resolve(), { once: true });
      });
      throw new Error("interrupted");
    });
    const result = await executor.run(job, controller.signal);
    assert.equal(result.timedOut, !abort);
    assert.equal(result.exitCode, null);
    assert.ok(removed);
    assert.ok(dir);
    await assert.rejects(stat(dir), { code: "ENOENT" });
  }
});

void test("Compose gives the runner only the current job subdirectory of the shared volume", () => {
  const args = createArgs("job", "/jobs/sandbox-abc/workspace", job, {
    image: "runner",
    volume: "test_jobs",
  });
  assert.ok(
    args.includes(
      "type=volume,src=test_jobs,dst=/workspace,volume-subpath=sandbox-abc/workspace,readonly",
    ),
  );
});

void test("untrusted container output cannot exceed the stream budget or return unsafe files", async () => {
  const { dockerExecutor } = await import("./docker.ts");
  for (const data of [
    { stdout: "x".repeat(124) },
    { outputFiles: [{ path: "../oops", content: "YQ==" }] },
    { outputFiles: [{ path: "a", content: "%" }] },
  ]) {
    const executor = dockerExecutor(async (args) =>
      args[0] === "start"
        ? JSON.stringify({
            stdout: "",
            stderr: "",
            exitCode: 0,
            truncatedStdout: false,
            truncatedStderr: false,
            outputFiles: [],
            ...data,
          })
        : "id",
    );
    await assert.rejects(
      executor.run(
        { ...job, limits: { ...job.limits, timeoutMs: 2000 } },
        new AbortController().signal,
      ),
    );
  }
});

void test("probe requires the configured Docker runtime as well as the image", async () => {
  const { dockerExecutor } = await import("./docker.ts");
  const executor = dockerExecutor(
    async (args) =>
      args[0] === "info" ? '{"ServerVersion":"29","Runtimes":{"runc":{}}}' : "sha256:abc",
    { image: "runner", runtime: "runsc" },
  );
  await assert.rejects(executor.probe(), /runtime/);
});

void test("a lost create response releases the job by its unique name", async () => {
  const { dockerExecutor } = await import("./docker.ts");
  let name: string | undefined;
  let removed: string | undefined;
  const executor = dockerExecutor(async (args) => {
    if (args[0] === "create") {
      name = args[args.indexOf("--name") + 1];
      throw new Error("Docker timed out");
    }
    removed = args[2];
    return "";
  });
  await assert.rejects(executor.run(job, new AbortController().signal), /Docker timed out/);
  assert.ok(name);
  assert.equal(removed, name);
});
