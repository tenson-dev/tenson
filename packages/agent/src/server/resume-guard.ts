import { isDeepStrictEqual } from "node:util";

import {
  INTERRUPT_PAYLOAD_METADATA_KEY,
  readInterruptBinding,
  validateInterruptResumeBatch,
  type Interrupt,
  type PendingInterruptResumeRecord,
  type RunAgentResumeItem,
  type ToolCallHookContext,
} from "@tanstack/ai";
import type { InterruptRecord, InterruptStore } from "@tanstack/ai-persistence";
import { type Database, type DatabaseTransaction, schema } from "@workspace/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import { approvalSchema } from "../interrupts";
import type { FormAnswer } from "./forms";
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

interface Approval {
  interruptId: string;
  toolName: string;
  action: string;
  args: unknown;
  edited: boolean;
}

export type ConsumeApproval = (
  call: Pick<ToolCallHookContext, "toolCallId" | "toolName" | "args">,
) => Approval | undefined;

export async function guardResume({
  pending,
  listByRun,
  resume,
  threadId,
  key,
  auth,
  registry,
  forms,
}: {
  pending: InterruptRecord[];
  listByRun: InterruptStore["listByRun"];
  resume: RunAgentResumeItem[];
  threadId: string;
  key: string | null;
  auth: AgentAuthContext;
  registry: ToolRegistry;
  forms: NonNullable<AgentProfile["forms"]>;
}) {
  if (key !== null && !/^[\x21-\x7E]{1,128}$/.test(key)) throw new ResumeError(400);
  if (!pending.length) throw new ResumeError(key === null ? 403 : 409);
  const byId = new Map(resume.map((item) => [item.interruptId, item]));
  if (byId.size !== resume.length) throw new ResumeError(400);
  const approvals = new Map<string, Approval>();
  const records: PendingInterruptResumeRecord[] = [];
  type Claim = Pick<
    typeof interrupts.$inferInsert,
    "interruptId" | "decision" | "decisionReason" | "editedArgs"
  >;
  const claims: Claim[] = [];
  function allowedForm(id: string | undefined) {
    const form = forms.find(({ definition }) => definition.id === id);
    if (!form || !registry.allowed(auth, form.toolName)) throw new ResumeError(403);
    return form;
  }
  for (const row of pending) {
    const item = byId.get(row.interruptId);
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
    if (binding.kind === "client-tool-execution") {
      const tool = registry.allowed(auth, binding.toolName)?.tool;
      if (!tool || tool.needsApproval || !("__toolSide" in tool) || tool.__toolSide !== "client")
        throw new ResumeError(403);
      // The SDK may defer client tools until a generic form in the same batch resolves.
      // Validate every binding below, but only claim receipts actually submitted.
      if (item) claims.push({ interruptId: row.interruptId, decision: item.status });
      continue;
    }
    if (!item || !key) throw new ResumeError(400);
    const claim: Claim = { interruptId: row.interruptId, decision: item.status };
    claims.push(claim);
    if (binding.kind === "generic") {
      const form = allowedForm(binding.definitionId);
      if (!binding.key) throw new ResumeError(403);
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
    const candidateArgs = editedArgs === undefined ? binding.originalArgs : editedArgs;
    let resolvedArgs: unknown;
    if (input instanceof z.ZodType) {
      const args = await input.safeParseAsync(candidateArgs);
      if (!args.success) throw new ResumeError(400);
      resolvedArgs = args.data;
    } else if (input && typeof input === "object" && !Array.isArray(input)) {
      // Remote MCP tools expose JSON Schema objects rather than Zod schemas.
      let validator: z.ZodType;
      try {
        validator = z.fromJSONSchema(input as z.core.JSONSchema.JSONSchema);
      } catch {
        throw new ResumeError(400);
      }
      const args = await validator.safeParseAsync(candidateArgs);
      if (!args.success) throw new ResumeError(400);
      resolvedArgs = args.data;
    } else {
      throw new ResumeError(400);
    }
    if (
      !entry.authorizeApproval ||
      !(await entry.authorizeApproval(auth, resolvedArgs, binding.originalArgs))
    )
      throw new ResumeError(403);
    if (approvals.has(binding.toolCallId)) throw new ResumeError(409);
    if (editedArgs !== undefined) claim.editedArgs = resolvedArgs;
    approvals.set(binding.toolCallId, {
      interruptId: row.interruptId,
      toolName: binding.toolName,
      action: entry.auditAction ?? entry.permission,
      args: resolvedArgs,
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
  // A deferred browser tool starts a new HTTP request before the model sees
  // the form answers. Restore only its already resolved siblings, never writes.
  const deferredAnswers: FormAnswer[] = [];
  if (forms.length && records.every(({ binding }) => binding.kind === "client-tool-execution")) {
    for (const row of await listByRun(interruptedRunId)) {
      if (row.status !== "resolved" || row.threadId !== threadId) continue;
      const descriptor = row.payload as Interrupt;
      const binding = readInterruptBinding(descriptor);
      if (binding?.kind !== "generic" || binding.generation !== generation) continue;
      const form = allowedForm(binding.definitionId);
      const payload = descriptor.metadata?.[INTERRUPT_PAYLOAD_METADATA_KEY];
      if (!binding.key || !form.accepts(payload, row.response)) throw new ResumeError(409);
      deferredAnswers.push({ form: form.definition.id, key: binding.key, response: row.response });
    }
  }
  let dispatched = false;
  const consume: ConsumeApproval = ({ toolCallId, toolName, args }) => {
    const approval = approvals.get(toolCallId);
    if (!approval || approval.toolName !== toolName || !isDeepStrictEqual(approval.args, args))
      return;
    approvals.delete(toolCallId);
    // Once the guard lets a write through, a failed continuation cannot prove it had no effect.
    dispatched = true;
    return approval;
  };
  const decidedAt = new Date();
  return {
    consume,
    decidedAt,
    outcomes: claims.flatMap(({ interruptId, decision, editedArgs }) =>
      decision === "approved" || decision === "rejected"
        ? [
            {
              interruptId,
              decision: editedArgs !== undefined ? ("edited" as const) : decision,
            } as const,
          ]
        : [],
    ),
    deferredAnswers,
    interruptedRunId,
    async releaseUnexecuted(db: Database) {
      if (dispatched) return;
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
      // submitted batch first. The first row owns the optional request key.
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
