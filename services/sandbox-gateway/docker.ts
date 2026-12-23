import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import { MiB, parseResult, type Job } from "./protocol.ts";

interface Config {
  image: string;
  runtime?: string;
  volume?: string;
}

export function createArgs(
  name: string,
  dir: string,
  job: Job,
  { image, runtime, volume }: Config,
) {
  if (runtime && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(runtime))
    throw new Error("Invalid runtime");
  if (volume && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(volume))
    throw new Error("Invalid volume");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/.test(image)) throw new Error("Invalid runner image");
  const { cpuLimit, memoryMb, diskMb, maxOutputBytes } = job.limits;
  return [
    "create",
    "--name",
    name,
    "--rm",
    "--pull=never",
    "--network=none",
    "--ipc=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--user=65532:65532",
    "--log-driver=none",
    "--cpus=" + cpuLimit,
    "--memory=" + memoryMb + "m",
    "--memory-swap=" + memoryMb + "m",
    "--pids-limit=64",
    "--tmpfs=/tmp:rw,noexec,nosuid,size=" + diskMb + "m",
    ...(runtime ? ["--runtime=" + runtime] : []),
    ...(volume
      ? [
          "--mount",
          "type=volume,src=" +
            volume +
            ",dst=/workspace,volume-subpath=" +
            basename(dirname(dir)) +
            "/workspace,readonly",
        ]
      : ["-v", dir + ":/workspace:ro"]),
    "--workdir=/workspace",
    image,
    job.language,
    "./" + job.entry,
    String(maxOutputBytes),
  ];
}

const execute = promisify(execFile);
async function docker(args: string[], signal?: AbortSignal) {
  const { stdout } = await execute("docker", args, {
    signal,
    killSignal: "SIGKILL",
    timeout: signal ? 0 : 5000,
    // Only the runner envelope crosses this pipe (base64 artifacts + escaped logs).
    maxBuffer: 16 * MiB + 6 * 262144,
  });
  return stdout.trim();
}

async function prepare(dir: string, job: Job, signal: AbortSignal) {
  await mkdir(dir, { mode: 0o755 });
  for (const file of job.files) {
    signal.throwIfAborted();
    const path = join(dir, file.path);
    await mkdir(dirname(path), { recursive: true, mode: 0o755 });
    await writeFile(path, file.data, { flag: "wx", mode: 0o444 });
  }
  // Absolute inside the runner only. Scratch space and outputs share one
  // tmpfs quota and no untrusted process ever writes to the host mount.
  await symlink("/tmp/outputs", join(dir, "outputs"));
}

export function dockerExecutor(
  cli = docker,
  config: Config = {
    image: process.env.SANDBOX_RUNNER_IMAGE || "tenson-sandbox-runner:local",
    runtime: process.env.SANDBOX_CONTAINER_RUNTIME,
    volume: process.env.SANDBOX_JOBS_VOLUME,
  },
) {
  return {
    async probe() {
      const info: { ServerVersion: string; Runtimes: Record<string, unknown> } = JSON.parse(
        await cli([
          "info",
          "--format",
          '{"ServerVersion":{{json .ServerVersion}},"Runtimes":{{json .Runtimes}}}',
        ]),
      );
      if (config.runtime && !Object.hasOwn(info.Runtimes, config.runtime))
        throw new Error("Unavailable runtime");
      await cli(["image", "inspect", "--format", "{{.Id}}", config.image]);
      return info.ServerVersion;
    },
    async run(job: Job, abort: AbortSignal) {
      const started = performance.now();
      const root = await mkdtemp(join(tmpdir(), "sandbox-"));
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), job.limits.timeoutMs);
      const signal = AbortSignal.any([deadline.signal, abort]);
      const dir = join(root, "workspace");
      let cid: string | undefined;
      let result: ReturnType<typeof parseResult> = {
        exitCode: null,
        stdout: "",
        stderr: "",
        truncatedStdout: false,
        truncatedStderr: false,
        outputFiles: [],
      };
      try {
        await prepare(dir, job, signal);
        signal.throwIfAborted();
        // Resolve create before cancellation: the script cannot start until
        // we have an ID to force-remove, even on a very short deadline.
        cid = "sandbox-" + randomUUID();
        cid = await cli(createArgs(cid, dir, job, config));
        signal.throwIfAborted();
        const output = await cli(["start", "--attach", cid], signal);
        cid = undefined;
        result = parseResult(JSON.parse(output), job.limits.maxOutputBytes);
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        clearTimeout(timer);
        try {
          if (cid) await cli(["rm", "-f", cid]).catch(() => undefined);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }
      const { exitCode, stdout, stderr, truncatedStdout, truncatedStderr, outputFiles } = result;
      return {
        ok: exitCode === 0 && !signal.aborted,
        exitCode,
        timedOut: deadline.signal.aborted,
        stdout,
        stderr,
        outputFiles,
        metrics: {
          durationMs: Math.round(performance.now() - started),
          truncatedStdout,
          truncatedStderr,
        },
      };
    },
  };
}
