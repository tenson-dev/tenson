import { addAbortListener } from "node:events";

import { sandboxLanguage } from "@tenson/shared";
import { z } from "zod";
export { sandboxLanguage };
export type SandboxLanguage = z.infer<typeof sandboxLanguage>;
export interface SandboxInputFile {
  path: string;
  content: Uint8Array;
  mimeType?: string;
  readOnly?: true;
}
export interface SandboxLimits {
  cpuLimit: number;
  memoryMb: number;
  diskMb: number;
  timeoutMs: number;
  maxOutputBytes: number;
  networkEnabled: false;
}
export type SandboxRunRequest = {
  language: SandboxLanguage;
  inputFiles: SandboxInputFile[];
  limits: SandboxLimits;
  signal?: AbortSignal;
} & ({ code: string; entryPath?: never } | { entryPath: string; code?: never });
export interface SandboxOutputFile {
  path: string;
  mimeType: string;
  content: Uint8Array;
  sizeBytes: number;
}
export interface SandboxResourceMetrics {
  durationMs: number;
  peakMemoryMb?: number;
  cpuTimeMs?: number;
  outputBytes: number;
  truncatedStdout: boolean;
  truncatedStderr: boolean;
}
export interface SandboxRunResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  outputFiles: SandboxOutputFile[];
  metrics: SandboxResourceMetrics;
  error?: string;
}
export interface SandboxRunner {
  run(request: SandboxRunRequest): Promise<SandboxRunResult>;
  probe?(
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; runtimeVersion?: string; error?: string }>;
}
interface Gateway {
  endpoint: string;
  credential?: string;
  fetch: typeof fetch;
}

// Buffer.write stops before a partial UTF-8 character. Both streams spend one budget.
function clip(value: string, budget: number) {
  const bytes = Buffer.byteLength(value);
  if (bytes <= budget) return { text: value, bytes, truncated: false };
  const buffer = Buffer.alloc(budget);
  const written = buffer.write(value);
  return { text: buffer.toString("utf8", 0, written), bytes: written, truncated: true };
}
function bounded(result: SandboxRunResult, limit: number): SandboxRunResult {
  const stdout = clip(result.stdout, limit);
  const stderr = clip(result.stderr, limit - stdout.bytes);
  return {
    ...result,
    stdout: stdout.text,
    stderr: stderr.text,
    metrics: {
      ...result.metrics,
      outputBytes: stdout.bytes + stderr.bytes,
      truncatedStdout: stdout.truncated || result.metrics.truncatedStdout,
      truncatedStderr: stderr.truncated || result.metrics.truncatedStderr,
    },
  };
}

const outputFile = z.strictObject({
  path: z.string(),
  mimeType: z.string(),
  content: z.instanceof(Uint8Array),
  sizeBytes: z.int().nonnegative(),
});
const responseSchema = z.object({
  ok: z.boolean(),
  exitCode: z.int().nullable(),
  timedOut: z.boolean(),
  stdout: z.string(),
  stderr: z.string(),
  outputFiles: z.array(outputFile.extend({ content: z.base64() })),
  metrics: z.object({
    durationMs: z.number().nonnegative(),
    peakMemoryMb: z.number().nonnegative().optional(),
    cpuTimeMs: z.number().nonnegative().optional(),
    truncatedStdout: z.boolean().default(false),
    truncatedStderr: z.boolean().default(false),
  }),
});
const safePath = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !/[\\:\p{Cc}]/u.test(path) &&
      path.split("/").every((part) => part !== "" && part !== ".." && part !== "."),
  );
// Skill archives accept paths up to 1024 bytes before the read-only mount prefix.
export const sandboxInputPath = safePath.refine((path) =>
  path.startsWith("skill/")
    ? Buffer.byteLength(path) <= 1024 + "skill/".length
    : path.length <= 512,
);
const pathSchema = safePath.max(512);

function checkPaths(files: { path: string }[], schema = pathSchema) {
  const seen = new Set<string>();
  for (const file of files) {
    if (!schema.safeParse(file.path).success || seen.has(file.path))
      throw new Error("Invalid sandbox path");
    seen.add(file.path);
  }
  return seen;
}
const inputSchema = z.strictObject({
  path: sandboxInputPath,
  content: z.instanceof(Uint8Array),
  mimeType: z.string().optional(),
  readOnly: z.literal(true).optional(),
});
export function isolatedRunner(runner: SandboxRunner): SandboxRunner {
  return {
    probe: runner.probe?.bind(runner),
    async run(request) {
      const { limits, inputFiles, entryPath } = request;
      const paths = checkPaths(inputFiles, sandboxInputPath);
      if (
        !z.array(inputSchema).safeParse(inputFiles).success ||
        (entryPath !== undefined && !paths.has(entryPath))
      )
        throw new Error("Invalid sandbox input");
      const started = performance.now();
      const timer = AbortSignal.timeout(limits.timeoutMs);
      const signal = request.signal ? AbortSignal.any([timer, request.signal]) : timer;
      try {
        signal.throwIfAborted();
        // Abort the transport and stop waiting even if DNS or the injected
        // runner never settles. The gateway owns the independent job deadline.
        const cancelled = Promise.withResolvers<never>();
        using _subscription = addAbortListener(signal, () => cancelled.reject(signal.reason));
        const result = await Promise.race([
          cancelled.promise,
          runner.run({
            ...request,
            signal,
            limits: { ...limits, networkEnabled: false },
            inputFiles: inputFiles.map((file) => ({ ...file, readOnly: true })),
          }),
        ]);
        signal.throwIfAborted();
        checkPaths(z.array(outputFile).parse(result.outputFiles));
        return bounded(result, limits.maxOutputBytes);
      } catch {
        return {
          ok: false,
          timedOut: timer.aborted,
          exitCode: null,
          stdout: "",
          stderr: "",
          outputFiles: [],
          metrics: {
            durationMs: Math.round(performance.now() - started),
            truncatedStderr: false,
            truncatedStdout: false,
            outputBytes: 0,
          },
        };
      }
    },
  };
}
// Bound streamed JSON before parsing, including base64 files and escaped text.
async function readResponse(response: Response, maxBytes: number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Gateway unavailable");
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    maxBytes -= chunk.byteLength;
    if (maxBytes < 0) throw new Error("Oversized gateway response");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
}
function gatewayRunner(gateway: Gateway, container: boolean): SandboxRunner {
  async function send(path: string, signal?: AbortSignal, body?: unknown) {
    return gateway.fetch(gateway.endpoint.replace(/\/$/, "") + path, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(gateway.credential ? { Authorization: "Bearer " + gateway.credential } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
  }
  return isolatedRunner({
    async probe(signal) {
      const start = performance.now();
      try {
        const response = await send("/probe", signal);
        const { ok, runtimeVersion } = z
          .object({ ok: z.boolean(), runtimeVersion: z.string().max(100).optional() })
          .parse(await readResponse(response, 4096));
        return { ok, runtimeVersion, latencyMs: Math.round(performance.now() - start) };
      } catch {
        return { ok: false, latencyMs: Math.round(performance.now() - start) };
      }
    },
    async run({ signal, inputFiles, ...body }) {
      const response = await send("/run", signal, {
        ...body,
        ...(container && { network: "none" }),
        inputFiles: inputFiles.map((file) => ({
          ...file,
          content: Buffer.from(file.content).toString("base64"),
        })),
      });
      const result = responseSchema.parse(
        await readResponse(response, 16 * 1024 * 1024 + 6 * body.limits.maxOutputBytes),
      );
      return {
        ...result,
        ok: result.ok && !result.timedOut && result.exitCode === 0,
        metrics: { ...result.metrics, outputBytes: 0 },
        outputFiles: result.outputFiles.map((file) => ({
          ...file,
          content: Buffer.from(file.content, "base64"),
        })),
      };
    },
  });
}
export function createRemoteSandbox(gateway: Gateway) {
  return gatewayRunner(gateway, false);
}
export function createContainerGateway(gateway: Gateway) {
  return gatewayRunner(gateway, true);
}
