import type { ChatMiddleware } from "@tanstack/ai";
import { schema, type Database } from "@tenson/db";
import { REDACTED_VALUE, redactSensitiveData } from "@tenson/shared";

import type { ToolRegistry } from "../tools/registry";
import { redactChatText } from "./middleware";

type ToolCall = typeof schema.agentRunToolCalls.$inferInsert;
type Retrieval = typeof schema.agentRunRetrievals.$inferInsert;
type Scope = Pick<ToolCall, "agentSlug" | "definitionVersionNumber" | "delegationPath">;
type Hit = Omit<Retrieval, keyof Scope | "runId" | "sequence" | "toolCallId" | "createdAt">;
export interface ToolEvidencePolicy {
  kind?: ToolCall["kind"];
  retrievals?: (metadata: Record<string, unknown>) => Hit[];
}
type WriteEvidence = (calls: ToolCall[], hits: Retrieval[]) => Promise<void>;

const SUMMARY_BYTES = 4096;

// PostgreSQL rejects NUL in text and in decoded jsonb keys and values. Clean only
// the evidence copy, before redaction, so a split credential cannot bypass masking.
function stripNul(text: string) {
  return text.replaceAll("\0", "");
}

function cleanJson(value: unknown): unknown {
  if (typeof value === "string") return stripNul(value);
  if (Array.isArray(value)) return value.map(cleanJson);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, part]) => [stripNul(key), cleanJson(part)]),
    );
  return value;
}

function withoutBinary(key: string, value: unknown) {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Blob)
    return REDACTED_VALUE;
  if (
    value &&
    typeof value === "object" &&
    "type" in value &&
    value.type === "Buffer" &&
    "data" in value
  )
    return REDACTED_VALUE;
  if (
    typeof value === "string" &&
    (/^data:.*;base64,/i.test(value) || /^(base64|blob|data)$/i.test(key))
  )
    return REDACTED_VALUE;
  return value;
}

export function evidenceSummary(value: unknown, original: unknown = value) {
  const json = JSON.stringify(value ?? null, withoutBinary);
  const originalBytes = Buffer.byteLength(
    original === value ? json : JSON.stringify(original ?? null),
  );
  const safe = JSON.stringify(
    redactSensitiveData(cleanJson(JSON.parse(json))),
    (_, part: unknown) => (typeof part === "string" ? redactChatText(part) : part),
  );
  if (Buffer.byteLength(safe) <= SUMMARY_BYTES)
    return { summary: JSON.parse(safe) as unknown, truncated: false, originalBytes };
  // A preview becomes a JSON string itself. Count its escaping and never split a Unicode scalar.
  let preview = "";
  let bytes = 2;
  for (const char of safe) {
    bytes += Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes > SUMMARY_BYTES) break;
    preview += char;
  }
  return { summary: preview, truncated: true, originalBytes };
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

type Outcome = Parameters<NonNullable<ChatMiddleware["onAfterToolCall"]>>[1];

interface PendingCall {
  sequence: number;
  toolName: string;
  toolCallId: string;
  args?: unknown;
  fromCache?: boolean;
  outcome?: Outcome;
}

function summarizeCall(
  call: PendingCall,
  kind: ToolCall["kind"],
  result: unknown,
  sourceCount?: number,
) {
  const output = fields(result);
  const error = call.outcome?.error ?? output.error;
  const failed = call.outcome?.ok === false || error != null || output.ok === false;
  const code = fields(error).code ?? output.errorCode;
  const message = error instanceof Error ? error.message : (error ?? output.message);
  // Only the access-controlled retrieval projection can expose excerpts. Delegation
  // tasks and answers are private conversation content, and sandbox streams stay out.
  let safeArgs = call.args;
  let safeOutput = result;
  if (sourceCount !== undefined) safeOutput = { sourceCount };
  if (kind === "delegation") {
    safeArgs = null;
    safeOutput = { ok: output.ok };
  }
  if (kind === "sandbox") {
    const { language, skillSlug, scriptPath } = fields(call.args);
    safeArgs = { language, skillSlug, scriptPath };
    const { ok, timedOut, exitCode, truncated } = output;
    safeOutput = { ok, timedOut, exitCode, truncated };
  }
  const args = evidenceSummary(safeArgs, call.args);
  const response = evidenceSummary(safeOutput, result);
  return {
    status: failed ? "failed" : "completed",
    durationMs: Math.round(call.outcome?.duration ?? 0),
    fromCache: call.fromCache ?? false,
    argsSummary: args.summary,
    argsTruncated: args.truncated,
    argsOriginalBytes: args.originalBytes,
    outputSummary: response.summary,
    outputTruncated: response.truncated,
    outputOriginalBytes: response.originalBytes,
    errorCode: failed && typeof code === "string" ? redactChatText(stripNul(code)) : null,
    errorMessage:
      failed && typeof message === "string" && kind !== "sandbox" && kind !== "delegation"
        ? Array.from(redactChatText(stripNul(message)))
            .slice(0, 4096)
            .join("")
        : null,
  };
}

export function createEvidenceRecorder(runId: string, write: WriteEvidence) {
  // Allocate at dispatch, before parallel tools or a nested chat can finish out of order.
  let callSequence = 0;
  let hitSequence = 0;
  return function middleware(
    scope: Scope,
    registry: ToolRegistry,
    interruptIds?: ReadonlyMap<string, string>,
    cache?: ChatMiddleware,
  ): ChatMiddleware {
    const pending = new Map<string, PendingCall>();
    function start(toolCallId: string, toolName: string) {
      if (!pending.has(toolCallId))
        pending.set(toolCallId, { toolCallId, toolName, sequence: ++callSequence });
      return pending.get(toolCallId)!;
    }

    async function flush(entries: { call: PendingCall; result?: unknown; status?: string }[]) {
      const calls: ToolCall[] = [];
      const hits: Retrieval[] = [];
      for (const { call, result, status } of entries) {
        const { sequence, toolCallId, toolName, outcome } = call;
        pending.delete(toolCallId);
        const { kind, riskLevel, retrievals } = registry.evidence(toolName);
        const identity = { runId, toolCallId: stripNul(toolCallId), ...scope };
        const sources =
          retrievals && outcome?.ok && outcome.metadata ? retrievals(outcome.metadata) : [];
        for (const hit of sources) {
          hits.push({
            ...hit,
            ...identity,
            sequence: ++hitSequence,
            knowledgeBaseName: stripNul(hit.knowledgeBaseName),
            documentName: stripNul(hit.documentName),
            headingPath: hit.headingPath.map(stripNul),
            location: cleanJson(hit.location),
            rerankStatus: stripNul(hit.rerankStatus),
            excerpt: Array.from(redactChatText(stripNul(hit.excerpt)))
              .slice(0, 500)
              .join(""),
          });
        }
        const summary = summarizeCall(call, kind, result, retrievals ? sources.length : undefined);
        calls.push({
          ...identity,
          ...summary,
          sequence,
          toolName: stripNul(toolName),
          kind,
          riskLevel,
          status: status ?? summary.status,
          interruptId: interruptIds?.get(toolCallId),
        });
      }
      if (calls.length) await write(calls, hits);
    }

    // A cancelled stream can leave a partially executed phase without the aggregate hook.
    function unfinished(status: string) {
      return flush(
        Array.from(pending.values(), (call) => ({
          call,
          result: call.outcome?.result,
          status: call.outcome ? undefined : status,
        })),
      );
    }
    return {
      name: "run-evidence",
      onChunk(_, chunk) {
        if (chunk.type === "TOOL_CALL_START") start(chunk.toolCallId, chunk.toolCallName);
      },
      async onBeforeToolCall(ctx, call) {
        const entry = start(call.toolCallId, call.toolName);
        entry.args = call.args;
        // The SDK reports a cache hit as a successful skip, indistinguishable from a guard skip afterwards.
        const decision = await cache?.onBeforeToolCall?.(ctx, call);
        entry.fromCache = decision?.type === "skip";
        return decision;
      },
      onGuardToolCall(_, call) {
        start(call.toolCallId, call.toolName).args = call.args;
      },
      async onAfterToolCall(ctx, info) {
        start(info.toolCallId, info.toolName).outcome = info;
        return cache?.onAfterToolCall?.(ctx, info);
      },
      onToolPhaseComplete(_, phase) {
        // Previews, invalid calls and client tools can bypass both execution hooks.
        const completed = phase.results.map((item) => ({
          call: start(item.toolCallId, item.toolName),
          result: item.result,
        }));
        const paused = [...phase.needsApproval, ...phase.needsClientExecution].map((item) => {
          const call = start(item.toolCallId, item.toolName);
          call.args = item.input;
          return { call, status: "interrupted" };
        });
        return flush([...completed, ...paused]);
      },
      onAbort: () => unfinished("aborted"),
      onError: () => unfinished("failed"),
    };
  };
}

export function runEvidence(db: Database, runId: string) {
  return createEvidenceRecorder(runId, async (calls, hits) => {
    if (!hits.length) {
      await db.insert(schema.agentRunToolCalls).values(calls);
      return;
    }
    await db.transaction(async (tx) => {
      await tx.insert(schema.agentRunToolCalls).values(calls);
      await tx.insert(schema.agentRunRetrievals).values(hits);
    });
  });
}
