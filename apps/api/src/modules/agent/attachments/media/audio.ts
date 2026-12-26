import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtempDisposable, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

import type { schema } from "@tenson/db";
import { AGENT_AUDIO_MAX_SECONDS, agentAudioContainer, type AttachmentFacts } from "@tenson/shared";
import { z } from "zod";

import type { ObjectStorageClient } from "../../../storage";

const run = promisify(execFile);
const input = ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "wav,mp3,mov"];
const processOptions = {
  timeout: 20_000,
  maxBuffer: 65_536,
  windowsHide: true,
  killSignal: "SIGKILL",
} as const;

function rejectInvalidAudio(error: unknown) {
  // Missing binaries, cancellation and timeouts are not malformed recordings.
  if (error instanceof Error && "code" in error && typeof error.code === "number") return;
  throw error;
}

function decode(path: string, range: AudioRange | undefined, signal: AbortSignal) {
  return run(
    "ffmpeg",
    [
      "-nostdin",
      "-xerror",
      "-abort_on",
      "empty_output",
      "-y",
      ...input,
      "-ss",
      String((range?.startMs ?? 0) / 1000),
      "-i",
      path,
      ...(range ? ["-t", String((range.endMs - range.startMs) / 1000)] : []),
      "-vn",
      "-sn",
      "-dn",
      "-map",
      "0:a:0",
      "-map_metadata",
      "-1",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      "-f",
      ...(range ? ["wav", path + ".wav"] : ["null", "-"]),
    ],
    { ...processOptions, signal },
  );
}

export async function withRecording<T>(
  storage: ObjectStorageClient,
  file: schema.FileRow,
  signal: AbortSignal,
  use: (path: string) => Promise<T>,
) {
  // MP4 headers can follow the track. A private seekable original also lets
  // the Worker extract only the missing ranges without re-downloading it.
  await using dir = await mkdtempDisposable(join(tmpdir(), "agent-audio-"));
  const path = join(dir.path, "original");
  const stream = await storage.readObject(file.objectKey, { signal, maxBytes: file.sizeBytes + 1 });
  await pipeline(stream, createWriteStream(path, { mode: 0o600 }), { signal });
  if ((await stat(path)).size !== file.sizeBytes) throw new Error("Incomplete audio");
  return await use(path);
}

const timing = { start_time: z.coerce.number().default(0), duration: z.coerce.number().positive() };
const inspection = z.object({
  format: z.object({ format_name: z.string(), ...timing }),
  streams: z.array(z.object({ codec_name: z.string().min(1), ...timing })),
});

export type AudioFacts = Extract<AttachmentFacts, { kind: "audio" }>;
export async function inspectRecording(
  path: string,
  mimeType: string,
  signal: AbortSignal,
  maxSeconds = AGENT_AUDIO_MAX_SECONDS,
): Promise<AudioFacts | "INVALID_MEDIA" | "NO_AUDIO_TRACK" | "DURATION_LIMIT"> {
  const container = agentAudioContainer(mimeType);
  if (!container) return "INVALID_MEDIA";
  const result = await run(
    "ffprobe",
    [
      ...input,
      "-select_streams",
      "a:0",
      "-show_entries",
      "format=format_name,start_time,duration:stream=codec_name,start_time,duration",
      "-of",
      "json",
      path,
    ],
    { ...processOptions, signal },
  ).catch(rejectInvalidAudio);
  if (!result) return "INVALID_MEDIA";
  const facts = inspection.safeParse(JSON.parse(result.stdout));
  if (!facts.success || !facts.data.format.format_name.split(",").includes(container))
    return "INVALID_MEDIA";
  const {
    format,
    streams: [track],
  } = facts.data;
  if (!track) return "NO_AUDIO_TRACK";
  const offset = Math.max(0, track.start_time - format.start_time);
  if (Math.max(format.duration, offset + track.duration) > maxSeconds) return "DURATION_LIMIT";
  // ffprobe can infer a duration even when the last packet is corrupt.
  // Decode the selected track to a null sink before allowing a message to bind it.
  if (!(await decode(path, undefined, signal).catch(rejectInvalidAudio))) return "INVALID_MEDIA";
  return {
    kind: "audio",
    container,
    audioTrack: track.codec_name,
    durationMs: Math.ceil(format.duration * 1000),
    audioOffsetMs: Math.round(offset * 1000),
    audioDurationMs: Math.ceil(track.duration * 1000),
  };
}

export type AudioRange = { startMs: number; endMs: number };

export function audioRanges(facts: AudioFacts) {
  const ranges: AudioRange[] = [];
  const end = facts.audioOffsetMs + facts.audioDurationMs;
  for (let startMs = facts.audioOffsetMs; startMs < end; startMs += 60_000) {
    ranges.push({ startMs, endMs: Math.min(startMs + 60_000, end) });
  }
  return ranges;
}

export async function extractAudio(path: string, range: AudioRange, signal: AbortSignal) {
  // The segment muxer cuts at packet boundaries and can exceed 60 seconds.
  // Seek each requested interval, decode only the inspected track and cap PCM.
  await decode(path, range, signal);
  return readFile(path + ".wav", { encoding: "base64", signal });
}
