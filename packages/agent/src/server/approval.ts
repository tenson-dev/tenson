import type { ChatMiddleware } from "@tanstack/ai";
import type { AuditLogPayload } from "@tenson/db";
import { redactSensitiveData } from "@tenson/shared";

import type { AgentAuthContext } from "./registry";
import type { ConsumeApproval } from "./resume-guard";

export type AgentAuditEvent = Pick<
  AgentAuthContext,
  "userId" | "apiKeyId" | "sessionId" | "impersonatedBy" | "ip"
> & {
  action: string;
  interruptId?: string;
  statusCode: number;
  durationMs: number;
  payload: AuditLogPayload;
};

export function approvalMiddleware(
  auth: AgentAuthContext,
  consume: ConsumeApproval | undefined,
  options: {
    audit?: (event: AgentAuditEvent) => Promise<void>;
    onError: (cause: unknown) => void;
    stopAfterWrite?: boolean;
    beforeDispatch?: () => Promise<void>;
    onDenied?: () => void;
  },
) {
  const active = new Map<string, (status: number, diff?: AuditLogPayload) => void>();
  const committed = new Map<string, string>();
  const middleware: ChatMiddleware = {
    name: "approval-audit",
    async onGuardToolCall(ctx, call) {
      if (!call.tool?.needsApproval) return;
      const approval = consume?.(call);
      if (!approval) {
        options.onDenied?.();
        return { type: "skip", result: { error: "FORBIDDEN" } };
      }
      await options.beforeDispatch?.();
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
                    approverId: approval.approverId,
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
