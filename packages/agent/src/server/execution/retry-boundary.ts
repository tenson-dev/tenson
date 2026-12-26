import type { ModelMessage, UIMessage } from "@tanstack/ai";
import { type Database, schema } from "@tenson/db";
import { and, eq, type SQL } from "drizzle-orm";

import { ChatRejected, type RetryAction, ThreadAccessError } from "./protocol";

const interrupts = schema.agentInterrupts;

export function readRunTag(message: { metadata?: unknown }): string | undefined {
  const metadata = message.metadata;
  if (!metadata || typeof metadata !== "object") return undefined;
  const tanstack = (metadata as Record<string, unknown>).tanstack;
  if (!tanstack || typeof tanstack !== "object") return undefined;
  const run = (tanstack as Record<string, unknown>).run;
  if (!run || typeof run !== "object") return undefined;
  const id = (run as Record<string, unknown>).id;
  return typeof id === "string" && id ? id : undefined;
}

export function isBlockingWriteInterrupt(row: {
  kind: string | null;
  status: string;
  decision: string | null;
}): boolean {
  if (row.kind !== "tool-approval") return false;
  if (row.status === "pending") return true;
  if (row.status === "resolved") return row.decision !== "rejected";
  return false;
}

export function createRetryBoundary({
  db,
  ownedInterrupt,
  authorize,
  loadThread,
}: {
  db: Database;
  ownedInterrupt: SQL;
  authorize: (threadId: string) => Promise<boolean>;
  loadThread: (threadId: string) => Promise<ModelMessage[]>;
}) {
  async function listBlockingWriteInterrupts(threadId: string) {
    const rows = await db
      .select({
        runId: interrupts.runId,
        toolCallId: interrupts.toolCallId,
        kind: interrupts.kind,
        status: interrupts.status,
        decision: interrupts.decision,
      })
      .from(interrupts)
      .where(
        and(
          ownedInterrupt,
          eq(interrupts.threadId, threadId),
          eq(interrupts.kind, "tool-approval"),
        ),
      );
    return rows.filter(isBlockingWriteInterrupt);
  }

  async function annotateApprovalBoundaries(response: Response, threadId: string) {
    if (!response.ok) return response;
    const blocking = await listBlockingWriteInterrupts(threadId);
    if (!blocking.length) return response;
    const toolCallIds = new Set(
      blocking.flatMap((row) => (row.toolCallId ? [row.toolCallId] : [])),
    );
    const runIds = new Set(blocking.map((row) => row.runId));
    const view = (await response.json()) as { messages: UIMessage[] };
    for (const message of view.messages) {
      if (message.role !== "assistant") continue;
      const runTag = readRunTag(message);
      const hasTool = message.parts.some(
        (part) => part.type === "tool-call" && toolCallIds.has(part.id),
      );
      if (hasTool || (runTag && runIds.has(runTag))) {
        message.metadata = { ...message.metadata, approvalBoundary: true };
      }
    }
    return Response.json(view, { headers: { "Cache-Control": "private, no-store" } });
  }

  async function planRetry(
    threadId: string,
    action: RetryAction,
    targetMessageId?: string,
    editedContent?: string,
  ): Promise<{ targetMessage: ModelMessage; parentRunId?: string }> {
    if (!(await authorize(threadId))) throw new ThreadAccessError();
    const history = await loadThread(threadId);
    if (!history.length) throw new ChatRejected(409, { reasonCode: "MESSAGE_NOT_FOUND" });
    let targetIdx = -1;
    if (action === "regenerate") {
      targetIdx = history.findLastIndex((message) => message.role === "user");
      if (targetIdx === -1) throw new ChatRejected(409, { reasonCode: "MESSAGE_NOT_FOUND" });
      if (targetMessageId && history[targetIdx]?.id !== targetMessageId) {
        throw new ChatRejected(409, { reasonCode: "NOT_LATEST_TURN" });
      }
    } else {
      targetIdx = history.findIndex(
        (message) => message.role === "user" && message.id === targetMessageId,
      );
      if (targetIdx === -1) throw new ChatRejected(409, { reasonCode: "MESSAGE_NOT_FOUND" });
    }
    const target = history[targetIdx]!;
    if (!target.id) throw new ChatRejected(409, { reasonCode: "MESSAGE_NOT_FOUND" });
    const removed = history.slice(targetIdx + 1);
    const removedToolCallIds = new Set<string>();
    const removedRunIds = new Set<string>();
    let firstRemovedRunId: string | undefined;
    for (const message of removed) {
      const runTag = readRunTag(message);
      if (runTag) {
        removedRunIds.add(runTag);
        firstRemovedRunId ??= runTag;
      }
      if (message.role === "assistant" && message.toolCalls) {
        for (const call of message.toolCalls) removedToolCallIds.add(call.id);
      }
      if (message.role === "tool" && message.toolCallId) {
        removedToolCallIds.add(message.toolCallId);
      }
    }
    let priorRunId: string | undefined;
    for (let index = targetIdx - 1; index >= 0; index -= 1) {
      const runTag = readRunTag(history[index]!);
      if (runTag) {
        priorRunId = runTag;
        break;
      }
    }
    const [blocking, threadRuns] = await Promise.all([
      listBlockingWriteInterrupts(threadId),
      db
        .select({ runId: schema.agentRuns.runId, startedAt: schema.agentRuns.startedAt })
        .from(schema.agentRuns)
        .where(eq(schema.agentRuns.threadId, threadId)),
    ]);
    const runStartedAt = new Map(threadRuns.map((row) => [row.runId, row.startedAt]));
    const priorStartedAt = priorRunId ? runStartedAt.get(priorRunId) : undefined;
    if (blocking.length) {
      const conflicts = blocking.some((row) => {
        if (row.toolCallId && removedToolCallIds.has(row.toolCallId)) return true;
        if (removedRunIds.has(row.runId)) return true;
        if (!priorRunId) return true;
        if (priorStartedAt !== undefined) {
          const startedAt = runStartedAt.get(row.runId);
          if (startedAt === undefined || startedAt > priorStartedAt) return true;
        }
        return false;
      });
      if (conflicts) throw new ChatRejected(409, { reasonCode: "APPROVAL_BOUNDARY_CONFLICT" });
    }
    let parentRunId = firstRemovedRunId;
    if (!parentRunId && threadRuns.length) {
      const candidate = [...threadRuns]
        .filter((row) => (priorStartedAt !== undefined ? row.startedAt > priorStartedAt : true))
        .sort((a, b) => b.startedAt - a.startedAt)[0];
      parentRunId = candidate?.runId;
    }
    const targetMessage: ModelMessage =
      action === "edit" && editedContent !== undefined
        ? { ...target, role: "user", content: editedContent }
        : target;
    return { targetMessage, parentRunId };
  }

  return { annotateApprovalBoundaries, planRetry };
}
