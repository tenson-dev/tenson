import { z } from "@hono/zod-openapi";
import { validationMessage } from "@tenson/shared";

import { paginationQueryFields } from "../../../lib/http/list-query";
import { agentInterruptItemSchema } from "../runs/schema";

const status = z.enum(["pending", "resolved", "expired", "cancelled"]);
export const approvalParams = z.object({ interruptId: z.string().min(1).max(256) });
export const approvalQuery = z.object({ ...paginationQueryFields(), status: status.optional() });
export const approvalItem = agentInterruptItemSchema
  .pick({
    interruptId: true,
    runId: true,
    originalArgs: true,
    editedArgs: true,
    decision: true,
    decisionReason: true,
    approverName: true,
    requestedAt: true,
    notifiedAt: true,
    decidedAt: true,
  })
  .extend({
    threadId: z.string(),
    agentId: z.string(),
    automationId: z.int().nullable(),
    toolName: z.string(),
    status,
    expiresAt: z.iso.datetime().nullable(),
  })
  .openapi("AgentApproval");
export const approvalPage = z
  .object({ items: approvalItem.array(), total: z.int(), page: z.int(), pageSize: z.int() })
  .openapi("AgentApprovalPage");
export type ApprovalQuery = z.output<typeof approvalQuery>;
export type ApprovalItem = z.output<typeof approvalItem>;

const invalid = validationMessage("validation.agentDecision");
export const decisionBody = z
  .strictObject({
    decision: z.enum(["approve", "reject"], invalid),
    editedArgs: z.record(z.string(), z.unknown(), invalid).optional(),
    reason: z.string(invalid).trim().max(200, invalid).optional(),
  })
  .refine((body) => body.decision === "approve" || body.editedArgs === undefined, invalid)
  .openapi("AgentApprovalDecision");
export type Decision = z.output<typeof decisionBody>;
export const accepted = z.object({ accepted: z.literal(true) });
