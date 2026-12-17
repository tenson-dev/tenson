import {
  INTERRUPT_PAYLOAD_METADATA_KEY,
  readInterruptBinding,
  validateInterruptResumeBatch,
  type Interrupt,
  type PendingInterruptResumeRecord,
  type RunAgentResumeItem,
} from "@tanstack/ai";
import type { InterruptRecord } from "@tanstack/ai-persistence";
import { type Database, type DatabaseTransaction, schema } from "@workspace/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import { approvalSchema } from "../interrupts";
import type { AgentAuthContext, AgentProfile, ToolRegistry } from "./registry";

const interrupts = schema.agentInterrupts;
const decision = z.discriminatedUnion("approved", [
  z.strictObject({
    approved: z.literal(true),
    editedArgs: z.unknown().optional(),
    payload: approvalSchema.approve,
  }),
  z.strictObject({ approved: z.literal(false), payload: approvalSchema.reject }),
]);
export class ResumeError extends Error {
  constructor(readonly status: 400 | 403 | 409) {
    super("Invalid continuation");
  }
}

export interface Approval {
  interruptId: string;
  toolName: string;
  action: string;
  args: unknown;
  edited: boolean;
}

export async function guardResume({
  pending,
  resume,
  threadId,
  key,
  auth,
  registry,
  forms,
}: {
  pending: InterruptRecord[];
  resume: RunAgentResumeItem[];
  threadId: string;
  key: string | null;
  auth: AgentAuthContext;
  registry: ToolRegistry;
  forms: NonNullable<AgentProfile["forms"]>;
}) {
  if (!key || !/^[\x21-\x7E]{1,128}$/.test(key)) throw new ResumeError(400);
  if (!pending.length) throw new ResumeError(409);
  const byId = new Map(resume.map((item) => [item.interruptId, item]));
  if (byId.size !== resume.length || pending.length !== resume.length) throw new ResumeError(400);
  const approvals = new Map<string, Approval>();
  const records: PendingInterruptResumeRecord[] = [];
  type Claim = Pick<
    typeof interrupts.$inferInsert,
    "interruptId" | "decision" | "decisionReason" | "editedArgs"
  >;
  const claims: Claim[] = [];
  for (const row of pending) {
    const item = byId.get(row.interruptId);
    if (!item) throw new ResumeError(409);
    const descriptor = row.payload as Interrupt;
    const binding = readInterruptBinding(descriptor);
    if (
      !binding ||
      binding.interruptedRunId !== row.runId ||
      binding.interruptId !== row.interruptId
    )
      throw new ResumeError(409);
    const record: PendingInterruptResumeRecord = {
      interruptId: row.interruptId,
      binding,
      payload: descriptor,
    };
    records.push(record);
    const claim: Claim = { interruptId: row.interruptId, decision: item.status };
    claims.push(claim);
    if (binding.kind === "generic") {
      const form = forms.find(({ definition }) => definition.id === binding.definitionId);
      if (!form || !registry.allowed(auth, form.toolName) || !binding.key)
        throw new ResumeError(403);
      const payload = descriptor.metadata?.[INTERRUPT_PAYLOAD_METADATA_KEY];
      record.genericRequest = form.definition.interrupt({
        key: binding.key,
        message: descriptor.message ?? "",
        reason: descriptor.reason,
        payload,
      });
      if (item.status === "resolved" && !form.accepts(payload, item.payload))
        throw new ResumeError(400);
      continue;
    }
    const entry = registry.allowed(auth, binding.toolName);
    if (
      !entry ||
      binding.kind !== "tool-approval" ||
      entry.riskLevel === "read" ||
      !entry.tool.needsApproval ||
      auth.impersonatedBy
    )
      throw new ResumeError(403);
    if (item.status === "cancelled") continue;
    const parsed = decision.safeParse(item.payload);
    if (!parsed.success) throw new ResumeError(400);
    claim.decisionReason = parsed.data.payload.reason;
    claim.decision = parsed.data.approved ? "approved" : "rejected";
    if (!parsed.data.approved) continue;
    const { editedArgs } = parsed.data;
    const input = entry.tool.inputSchema;
    if (!(input instanceof z.ZodType)) throw new ResumeError(400);
    const args = await input.safeParseAsync(
      editedArgs === undefined ? binding.originalArgs : editedArgs,
    );
    if (!args.success) throw new ResumeError(400);
    if (
      !entry.authorizeApproval ||
      !(await entry.authorizeApproval(auth, args.data, binding.originalArgs))
    )
      throw new ResumeError(403);
    if (approvals.has(binding.toolCallId)) throw new ResumeError(409);
    if (editedArgs !== undefined) claim.editedArgs = args.data;
    approvals.set(binding.toolCallId, {
      interruptId: row.interruptId,
      toolName: binding.toolName,
      action: entry.auditAction ?? entry.permission,
      args: args.data,
      edited: editedArgs !== undefined,
    });
  }
  const { interruptedRunId, generation } = records[0]!.binding;
  const validated = await validateInterruptResumeBatch({
    threadId,
    interruptedRunId,
    generation,
    pending: records,
    resume,
    tools: registry.tools(auth),
  });
  if (validated.errors.length) throw new ResumeError(400);
  const approvedCount = approvals.size;
  const decidedAt = new Date();
  return {
    approvals,
    interruptedRunId,
    async releaseUnexecuted(db: Database) {
      // A failed continuation is retryable only if no write passed the execution guard.
      if (approvals.size !== approvedCount) return;
      await db
        .update(interrupts)
        .set({
          decidedAt: null,
          approverId: null,
          idempotencyKey: null,
          decision: null,
          decisionReason: null,
          editedArgs: null,
        })
        .where(
          and(
            eq(interrupts.threadId, threadId),
            eq(interrupts.status, "pending"),
            eq(interrupts.decidedAt, decidedAt),
            inArray(interrupts.interruptId, [...byId.keys()]),
          ),
        );
    },
    async claim(tx: DatabaseTransaction) {
      // The SDK commits terminal responses *after* tool execution. Claim the whole
      // batch first. The first row owns the unique request key; all rows are sealed.
      for (const [index, { interruptId, ...fields }] of claims.entries()) {
        const result = await tx
          .update(interrupts)
          .set({
            ...fields,
            decidedAt,
            approverId: auth.userId,
            idempotencyKey: index === 0 ? key : undefined,
          })
          .where(
            and(
              eq(interrupts.threadId, threadId),
              eq(interrupts.interruptId, interruptId),
              eq(interrupts.status, "pending"),
              isNull(interrupts.decidedAt),
            ),
          )
          .returning({ id: interrupts.interruptId });
        if (!result.length) throw new ResumeError(409);
      }
    },
  };
}
