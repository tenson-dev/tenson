import { redactChatText } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import type { Usage } from "@tenson/metering";
import { ERROR_CODES, normalizeVoiceDictationMime } from "@tenson/shared";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";

import { DomainError } from "../../../lib/errors";
import type { AppBindings } from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthzContext } from "../../../middlewares/auth";
import { assertModelConnection } from "../models/connection";
import {
  transcriptionTokenUsage,
  transcribeAudio,
  transcriptionProtocol,
} from "../models/transcription";
import { createAgentMeter } from "../observability/meter";
import { loadAgentMediaPolicy } from "../policy/settings";

const {
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;

const VOICE_DICTATION_ACTIVITY = "voice.dictation";

async function parseDictationUpload(
  c: Context<AppBindings>,
  limits: { maxBytes: number; maxSizeMb: number; maxDurationSeconds: number },
) {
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
  if (candidate.size > limits.maxBytes) {
    throw DomainError.badRequest("errors.voiceDictationFileTooLarge", {
      maxMb: limits.maxSizeMb,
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
      if (duration > limits.maxDurationSeconds) {
        throw DomainError.badRequest("errors.voiceDictationDurationLimit", {
          maxSeconds: limits.maxDurationSeconds,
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
  const [{ target, hosts }, mediaPolicy] = await Promise.all([
    resolveTranscriptionTarget(runtime),
    loadAgentMediaPolicy(runtime.settings),
  ]);
  const { file, mime } = await parseDictationUpload(c, {
    maxBytes: mediaPolicy.dictationMaxBytes,
    maxSizeMb: mediaPolicy.dictationMaxSizeMb,
    maxDurationSeconds: mediaPolicy.dictationMaxDurationSeconds,
  });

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
  const decision = await meter.admit(usage);
  if (decision.status !== 200) {
    if (decision.status === 429) {
      c.header("Retry-After", String(decision.retryAfter));
      throw new DomainError(429, ERROR_CODES.RATE_LIMITED, "errors.quotaRetry", {
        retryAfter: decision.retryAfter,
      });
    }
    throw new DomainError(402, ERROR_CODES.RATE_LIMITED, "errors.quotaExceeded");
  }
  await meter.record(usage);

  const data = Buffer.from(await file.arrayBuffer()).toString("base64");
  let result: Awaited<ReturnType<typeof transcribeAudio>>;
  try {
    result = await transcribeAudio(target, { mime, data }, hosts, c.req.raw.signal);
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.voiceDictationFailed");
  }

  const tokens = transcriptionTokenUsage(result.usage);
  if (tokens)
    await meter.record({ ...usage, ...tokens, idempotencyKey: `dictation-${requestId}-tokens` });
  const cleaned = target.apiKey ? result.text.replaceAll(target.apiKey, "[redacted]") : result.text;
  return { text: redactChatText(cleaned.trim()) };
}
