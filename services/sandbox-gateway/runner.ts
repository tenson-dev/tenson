import { once } from "node:events";
import { constants, lstat, opendir, open } from "node:fs/promises";
import { join } from "node:path";

import { safePath, checkOutputLimit } from "./protocol.ts";

export async function collect(root: string) {
  const files: { path: string; content: string }[] = [];
  let total = 0;
  async function visit(path: string) {
    if (path && (!safePath(path) || path.length > 512)) throw new Error("Invalid output path");
    const file = join(root, path);
    const stat = await lstat(file);
    if (stat.isDirectory()) {
      for await (const entry of await opendir(file)) await visit(join(path, entry.name));
    } else if (stat.isFile()) {
      total += stat.size;
      checkOutputLimit(stat.size, total, files.length + 1);
      await using handle = await open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const data = Buffer.alloc(stat.size);
      if ((await handle.read(data)).bytesRead !== stat.size) throw new Error("Incomplete output");
      files.push({
        path,
        content: data.toString("base64"),
      });
    }
  }
  await visit("");
  return files;
}

// Drain both pipes to EOF even after truncation. Killing a verbose script
// would change its exit code and could lose artifacts written later.
async function drain(stream: AsyncIterable<Buffer>, limit: number) {
  const buffer = Buffer.alloc(limit);
  let size = 0;
  for await (const chunk of stream) {
    if (size < limit) chunk.copy(buffer, size);
    size += chunk.length;
  }
  return (budget: number) => {
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      buffer.subarray(0, Math.min(size, budget)),
      { stream: size > budget },
    );
    const output = Buffer.alloc(budget);
    const bytes = output.write(text);
    return {
      text: output.toString("utf8", 0, bytes),
      bytes,
      truncated: size > budget || bytes < Buffer.byteLength(text),
    };
  };
}
export async function capture(
  out: AsyncIterable<Buffer>,
  err: AsyncIterable<Buffer>,
  limit: number,
) {
  const [readOut, readErr] = await Promise.all([drain(out, limit), drain(err, limit)]);
  const stdout = readOut(limit);
  const stderr = readErr(limit - stdout.bytes);
  return {
    stdout: stdout.text,
    stderr: stderr.text,
    truncatedStdout: stdout.truncated,
    truncatedStderr: stderr.truncated,
  };
}

// This entry point is shipped only in the runner. No Docker socket or
// gateway credential crosses the container boundary.
if (import.meta.main) {
  const { spawn } = await import("node:child_process");
  const { mkdir } = await import("node:fs/promises");
  const [language, entry, budget] = process.argv.slice(2);
  if (!entry || !budget) throw new Error("Missing runner arguments");
  await mkdir("/tmp/outputs");
  const child = spawn(language === "python" ? "python3" : "node", [entry], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [[exitCode], streams] = await Promise.all([
    once(child, "close"),
    capture(child.stdout, child.stderr, Number(budget)),
  ]);
  const outputFiles = await collect("/tmp/outputs");
  process.stdout.write(JSON.stringify({ ...streams, exitCode, outputFiles }));
}
