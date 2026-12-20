import { redactChatText } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import type { Usage } from "@tenson/metering";
import {
  ERROR_CODES,
  normalizeVoiceDictationMime,
  VOICE_DICTATION_MAX_BYTES,
  VOICE_DICTATION_MAX_DURATION_SECONDS,
} from "@tenson/shared";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";

import { DomainError } from "../../lib/errors";
import type { AppBindings } from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import { createAgentMeter } from "./meter";
import { assertModelConnection } from "./models/connection";
import { transcribeAudio, transcriptionProtocol } from "./models/transcription";

const {
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;

const VOICE_DICTATION_ACTIVITY = "voice.dictation";

async function parseDictationUpload(c: Context<AppBindings>) {
  const contentType = c.req.header("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("multipart/form-data")) {
    throw DomainError.badRequest("errors.voiceDictationAudioRequired");
  }
  const body = await c.req.parseBody().catch(() => {
    throw DomainError.badRequest("errors.voiceDictationAudioRequired");
  });
  const candidate = body.audio ?? body.file;
  if (!(candidate instanceof File) || candidate.size === 0) {
    throw DomainError.badRequest("errors.voiceDictationAudioRequired");
  }
  if (candidate.size > VOICE_DICTATION_MAX_BYTES) {
    throw DomainError.badRequest("errors.voiceDictationFileTooLarge", {
      maxMb: VOICE_DICTATION_MAX_BYTES / 1024 / 1024,
    });
  }
  const mime = normalizeVoiceDictationMime(candidate.type);
  if (!mime) {
    throw DomainError.badRequest("errors.voiceDictationUnsupportedFormat");
  }
  const rawDuration = body.durationSeconds;
  if (rawDuration !== undefined) {
    if (typeof rawDuration !== "string") {
      throw DomainError.badRequest("errors.voiceDictationInvalidDuration");
    }
    if (rawDuration.trim().length > 0) {
      const duration = Number(rawDuration);
      if (!Number.isFinite(duration) || duration < 0) {
        throw DomainError.badRequest("errors.voiceDictationInvalidDuration");
      }
      if (duration > VOICE_DICTATION_MAX_DURATION_SECONDS) {
        throw DomainError.badRequest("errors.voiceDictationDurationLimit", {
          maxSeconds: VOICE_DICTATION_MAX_DURATION_SECONDS,
        });
      }
    }
  }
  return { file: candidate, mime };
}

async function resolveTranscriptionTarget(runtime: ApiRuntime) {
  const [row] = await runtime.db
    .select({
      name: models.name,
      connection: connections,
    })
    .from(assignments)
    .innerJoin(models, eq(assignments.modelId, models.id))
    .innerJoin(connections, eq(models.connectionId, connections.id))
    .where(
      and(
        eq(assignments.slot, "attachmentTranscription"),
        eq(models.enabled, true),
        eq(models.type, "asr"),
      ),
    );
  if (!row || !transcriptionProtocol(row.connection.provider, row.name)) {
    throw new DomainError(
      503,
      ERROR_CODES.SERVICE_UNAVAILABLE,
      "errors.attachmentTranscriptionMissing",
    );
  }
  const target = { ...runtime.modelAccess.remote(row.connection), name: row.name };
  const hosts = runtime.modelAccess.hostsFor(target);
  await assertModelConnection(target, hosts).catch(() => {
    throw new DomainError(
      503,
      ERROR_CODES.SERVICE_UNAVAILABLE,
      "errors.attachmentTranscriptionMissing",
    );
  });
  return { target, hosts };
}

export async function handleVoiceDictation(
  c: Context<AppBindings>,
  runtime: ApiRuntime,
  agentId: string,
) {
  // Verify ASR availability first so unconfigured deployments reject with 503
  // without buffering the uploaded audio payload.
  const { target, hosts } = await resolveTranscriptionTarget(runtime);
  const { file, mime } = await parseDictationUpload(c);

  const { userId, deptId } = requireAuthzContext(c);
  const apiKeyId = c.get("apiKeyId");
  const requestId = c.get("requestId");
  const meter = createAgentMeter(runtime);
  const usage: Usage = {
    userId,
    deptId,
    apiKeyId,
    agentId,
    metricCode: "ai.requests",
    quantity: 1n,
    idempotencyKey: `dictation-${requestId}-request`,
    metadata: { activity: VOICE_DICTATION_ACTIVITY },
  };
  const decision = await meter?.admit(usage);
  if (decision && decision.status !== 200) {
    if (decision.status === 429) {
      c.header("Retry-After", String(decision.retryAfter));
      throw new DomainError(429, ERROR_CODES.RATE_LIMITED, "errors.quotaRetry", {
        retryAfter: decision.retryAfter,
      });
    }
    throw new DomainError(402, ERROR_CODES.RATE_LIMITED, "errors.quotaExceeded");
  }
  await meter?.record(usage);

  const data = Buffer.from(await file.arrayBuffer()).toString("base64");
  let result: Awaited<ReturnType<typeof transcribeAudio>>;
  try {
    result = await transcribeAudio(target, { mime, data }, hosts, c.req.raw.signal);
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.voiceDictationFailed");
  }

  const reported = result.usage;
  if (reported && meter) {
    const input = reported.input_tokens ?? reported.prompt_tokens;
    const output = reported.output_tokens ?? reported.completion_tokens;
    const tokens =
      reported.total_tokens ??
      (input !== undefined && output !== undefined ? input + output : undefined);
    if (tokens !== undefined || reported.cost !== undefined) {
      await meter.record({
        ...usage,
        metricCode: "ai.tokens",
        quantity: BigInt(tokens ?? 0),
        costMicroUsd: BigInt(Math.ceil((reported.cost ?? 0) * 1_000_000)),
        idempotencyKey: `dictation-${requestId}-tokens`,
      });
    }
  }

  const cleaned = target.apiKey ? result.text.replaceAll(target.apiKey, "[redacted]") : result.text;
  return { text: redactChatText(cleaned.trim()) };
}
