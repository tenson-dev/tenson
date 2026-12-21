import { extname } from "node:path";
export const MiB = 1024 * 1024;

export function safePath(path: string) {
  return (
    path.isWellFormed() &&
    !/[\\:\p{Cc}]/u.test(path) &&
    path
      .split("/")
      .every(
        (part) => part !== "" && part !== "." && part !== ".." && Buffer.byteLength(part) <= 255,
      )
  );
}

function object(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw new Error("Invalid fields");
}

function integer(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Error("Invalid limit");
  return value;
}

function decode(content: string) {
  const data = Buffer.from(content, "base64");
  if (data.toString("base64") !== content) throw new Error("Invalid base64");
  return data;
}

export function parseJob(value: unknown) {
  object(value, ["language", "code", "entryPath", "network", "inputFiles", "limits"]);
  const { language, code, entryPath, network, inputFiles, limits } = value;
  object(limits, [
    "cpuLimit",
    "memoryMb",
    "diskMb",
    "timeoutMs",
    "maxOutputBytes",
    "networkEnabled",
  ]);
  const { cpuLimit } = limits;
  if (
    typeof cpuLimit !== "number" ||
    cpuLimit < 0.1 ||
    cpuLimit > 8 ||
    network !== "none" ||
    limits.networkEnabled !== false ||
    (language !== "python" && language !== "javascript") ||
    !Array.isArray(inputFiles)
  )
    throw new Error("Invalid job");
  const resources = {
    cpuLimit,
    memoryMb: integer(limits.memoryMb, 32, 4096),
    diskMb: integer(limits.diskMb, 1, 1024),
    timeoutMs: integer(limits.timeoutMs, 100, 120000),
    maxOutputBytes: integer(limits.maxOutputBytes, 1, 262144),
  };
  const paths = new Set<string>();
  let bytes = 0;
  const files = inputFiles.map((file: unknown) => {
    object(file, ["path", "content", "mimeType", "readOnly"]);
    const { path, content, mimeType, readOnly } = file;
    if (
      typeof path !== "string" ||
      !safePath(path) ||
      paths.has(path) ||
      (path.startsWith("skill/") ? Buffer.byteLength(path) > 1030 : path.length > 512) ||
      /^(?:outputs|\.runner\.py|\.runner\.js)(?:\/|$)/u.test(path) ||
      typeof content !== "string" ||
      (mimeType !== undefined && typeof mimeType !== "string") ||
      (readOnly !== undefined && readOnly !== true)
    )
      throw new Error("Invalid input");
    paths.add(path);
    const data = decode(content);
    bytes += data.length;
    if (bytes > Math.min(32, resources.diskMb) * MiB) throw new Error("Invalid content");
    return { path, data };
  });
  for (const path of paths) {
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
      if (paths.has(path.slice(0, i))) throw new Error("Conflicting paths");
    }
  }
  let entry: string;
  if (
    typeof code === "string" &&
    code.length > 0 &&
    code.length <= 65536 &&
    entryPath === undefined
  ) {
    entry = language === "python" ? ".runner.py" : ".runner.js";
    files.push({ path: entry, data: Buffer.from(code) });
  } else if (code === undefined && typeof entryPath === "string" && paths.has(entryPath)) {
    entry = entryPath;
  } else throw new Error("Expected code or a mounted entry");
  return { language, entry, files, limits: resources };
}
export type Job = ReturnType<typeof parseJob>;

const types = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".pdf", "application/pdf"],
  [".txt", "text/plain"],
  [".md", "text/plain"],
  [".csv", "text/csv"],
  [".json", "application/json"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
]);

export function checkOutputLimit(size: number, total: number, count: number) {
  if (size > 5 * MiB || total > 10 * MiB || count > 5) throw new Error("Output limit exceeded");
}

// The runner shares its container with untrusted code. Validate its entire
// reply here and derive metadata from the actual bytes and filename.
export function parseResult(value: unknown, budget: number) {
  object(value, [
    "exitCode",
    "stdout",
    "stderr",
    "truncatedStdout",
    "truncatedStderr",
    "outputFiles",
  ]);
  const { exitCode, stdout, stderr, truncatedStdout, truncatedStderr, outputFiles } = value;
  if (
    typeof stdout !== "string" ||
    typeof stderr !== "string" ||
    Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > budget ||
    typeof truncatedStdout !== "boolean" ||
    typeof truncatedStderr !== "boolean" ||
    !Array.isArray(outputFiles)
  )
    throw new Error("Invalid execution result");
  const seen = new Set<string>();
  let total = 0;
  const files = outputFiles.map((file: unknown) => {
    object(file, ["path", "content"]);
    const { path, content } = file;
    if (
      typeof path !== "string" ||
      !safePath(path) ||
      path.length > 512 ||
      seen.has(path) ||
      typeof content !== "string"
    )
      throw new Error("Invalid output");
    seen.add(path);
    const sizeBytes = decode(content).length;
    total += sizeBytes;
    checkOutputLimit(sizeBytes, total, seen.size);
    return {
      path,
      content,
      sizeBytes,
      mimeType: types.get(extname(path).toLowerCase()) ?? "application/octet-stream",
    };
  });
  return {
    exitCode: exitCode === null ? null : integer(exitCode, 0, 255),
    stdout,
    stderr,
    truncatedStdout,
    truncatedStderr,
    outputFiles: files,
  };
}
