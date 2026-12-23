import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { collect } from "./runner.ts";

async function workspace(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "outputs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

void test("only real files under outputs are returned, with relative paths", async (t) => {
  const dir = await workspace(t);
  await mkdir(join(dir, "nested"));
  await writeFile(join(dir, "nested", "chart.png"), Buffer.from([0, 255]));
  await symlink(import.meta.filename, join(dir, "link.txt"));
  await symlink(dir, join(dir, "cycle"));
  assert.deepEqual(await collect(dir), [{ path: "nested/chart.png", content: "AP8=" }]);
});

void test("rejects unsafe paths and artifacts over individual, total or count limits", async (t) => {
  for (const [count, bytes, name] of [
    [1, 1, "bad:name"],
    [1, 5242881, "big"],
    [3, 4194304, "total"],
    [6, 1, "count"],
  ] as const) {
    const dir = await workspace(t);
    for (let i = 0; i < count; i++) {
      const path = join(dir, name + i);
      await writeFile(path, "");
      await truncate(path, bytes);
    }
    await assert.rejects(collect(dir));
  }
});

void test("streams share one byte budget without splitting UTF-8 even across chunks", async () => {
  const { capture } = await import("./runner.ts");
  const { Readable } = await import("node:stream");
  const bytes = Buffer.from("好好");
  const result = await capture(
    Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]),
    Readable.from([Buffer.from("abc")]),
    5,
  );
  assert.deepEqual(result, {
    stdout: "好",
    stderr: "ab",
    truncatedStdout: true,
    truncatedStderr: true,
  });
  assert.deepEqual(await capture(Readable.from([Buffer.from("你好")]), Readable.from([]), 6), {
    stdout: "你好",
    stderr: "",
    truncatedStdout: false,
    truncatedStderr: false,
  });
});
