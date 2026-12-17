import { isDeepStrictEqual } from "node:util";

import type { ChatMiddleware } from "@tanstack/ai";
import type { AuditLogPayload } from "@workspace/db";
import { redactSensitiveData } from "@workspace/shared";

import type { AgentAuthContext } from "./registry";
import type { Approval } from "./resume-guard";

export type AgentAuditEvent = Pick<
  AgentAuthContext,
  "userId" | "apiKeyId" | "sessionId" | "impersonatedBy" | "ip"
> & {
  action: string;
  interruptId: string;
  statusCode: number;
  durationMs: number;
  payload: AuditLogPayload;
};

export function approvalMiddleware(
  auth: AgentAuthContext,
  decisions: Map<string, Approval>,
  options: {
    audit?: (event: AgentAuditEvent) => Promise<void>;
    onError: (cause: unknown) => void;
    stopAfterWrite?: boolean;
    onDenied?: () => void;
  },
) {
  const active = new Map<string, (status: number, diff?: AuditLogPayload) => void>();
  const committed = new Map<string, string>();
  const middleware: ChatMiddleware = {
    name: "approval-audit",
    onGuardToolCall(ctx, call) {
      if (!call.tool?.needsApproval) return;
      const approval = decisions.get(call.toolCallId);
      if (
        !approval ||
        approval.toolName !== call.toolName ||
        !isDeepStrictEqual(approval.args, call.args)
      ) {
        options.onDenied?.();
        return { type: "skip", result: { error: "FORBIDDEN" } };
      }
      decisions.delete(call.toolCallId);
      const start = Date.now();
      active.set(call.toolCallId, (statusCode, diff) => {
        active.delete(call.toolCallId);
        if (statusCode === 200) committed.set(call.toolCallId, approval.interruptId);
        const { userId, apiKeyId, sessionId, impersonatedBy, ip } = auth;
        ctx.defer(
          Promise.resolve()
            .then(() =>
              options.audit?.({
                userId,
                apiKeyId,
                sessionId,
                impersonatedBy,
                ip,
                interruptId: approval.interruptId,
                action: approval.action,
                statusCode,
                durationMs: Date.now() - start,
                payload: redactSensitiveData({
                  ...diff,
                  meta: {
                    ...diff?.meta,
                    threadId: ctx.threadId,
                    runId: ctx.runId,
                    toolCallId: call.toolCallId,
                    edited: approval.edited,
                  },
                }) as AuditLogPayload,
              }),
            )
            .catch(options.onError),
        );
      });
    },
    onAfterToolCall(_, info) {
      active.get(info.toolCallId)?.(info.ok ? 200 : 500);
      const interruptId = committed.get(info.toolCallId);
      if (interruptId)
        return {
          type: "replaceResult",
          result: info.result,
          metadata: { ...info.metadata, interruptId },
        };
    },
    onShouldContinue() {
      if (committed.size && options.stopAfterWrite) return false;
    },
  };
  return {
    middleware,
    recordCommitted: (id: string, diff: AuditLogPayload) => active.get(id)?.(200, diff),
  };
}
