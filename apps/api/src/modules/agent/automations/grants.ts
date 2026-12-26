import { schema } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, eq, isNotNull } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { recordAuditDiff } from "../../../middlewares/audit";
import type { AgentServices } from "../chat/runtime";
import { resolveAgent } from "../definitions/access";
import { createMcpServerService } from "../mcp/service";
import { builtinTools } from "../tools/builtins";

const {
  agentAutomations: rules,
  agentAutomationGrants: grants,
  agentRuns: runs,
  agentInterrupts: interrupts,
  agentThreads: threads,
} = schema;
const dto = ({ id, toolName, riskLevel, createdAt }: typeof grants.$inferSelect) => ({
  id,
  toolName,
  riskLevel,
  createdAt: createdAt.toISOString(),
});
export function automationGrants(runtime: AgentServices) {
  const { db } = runtime;
  async function list(actor: AuthzSnapshot, id: number) {
    const { userId } = actor;
    const [rule] = await db
      .select()
      .from(rules)
      .where(and(eq(rules.id, id), eq(rules.userId, userId)));
    if (!rule) throw DomainError.notFound("errors.notFound");
    const [stored, history] = await Promise.all([
      db
        .select()
        .from(grants)
        .where(and(eq(grants.automationId, id), eq(grants.userId, userId))),
      db
        .selectDistinct({ name: interrupts.toolName })
        .from(interrupts)
        .innerJoin(runs, eq(interrupts.runId, runs.runId))
        .innerJoin(threads, eq(threads.id, runs.threadId))
        .where(
          and(
            eq(runs.automationId, id),
            eq(threads.userId, userId),
            eq(threads.agentId, rule.agentSlug),
            eq(interrupts.approverId, userId),
            eq(interrupts.status, "resolved"),
            eq(interrupts.decision, "approved"),
            isNotNull(interrupts.toolName),
          ),
        ),
    ]);
    const names = new Set(history.map((h) => h.name));
    for (const g of stored) names.delete(g.toolName);
    const candidates: Pick<typeof grants.$inferSelect, "toolName" | "riskLevel">[] = [];
    if (names.size) {
      const definition = await resolveAgent(db, actor, rule.agentSlug);
      const remote = history.some((h) => h.name?.startsWith("mcp__"))
        ? await createMcpServerService({
            db,
            fieldCryptoKeyRing: runtime.fieldCryptoKeyRing,
            allowedHosts: runtime.approvals?.allowedHosts,
          }).loadRuntimeToolsForActor(rule.agentSlug, actor)
        : undefined;
      try {
        const entries = builtinTools(runtime, rule.agentSlug).tools.filter((e) =>
          definition.tools.includes(e.tool.name),
        );
        for (const { tool, riskLevel, permission, additionalPermissions } of [
          ...entries,
          ...(remote?.tools ?? []),
        ]) {
          if (
            names.has(tool.name) &&
            tool.execute &&
            riskLevel !== "read" &&
            tool.name !== "createMyAutomation" &&
            tool.name !== "updateMyAutomationStatus" &&
            [permission, ...(additionalPermissions ?? [])].every((p) =>
              actor.permissions.includes(p),
            )
          )
            candidates.push({ toolName: tool.name, riskLevel });
        }
      } finally {
        await remote?.close();
      }
    }
    return { grants: stored.map(dto), candidates };
  }
  return {
    list,
    async add(actor: AuthzSnapshot, id: number, toolName: string) {
      const candidate = (await list(actor, id)).candidates.find((c) => c.toolName === toolName);
      if (!candidate) throw DomainError.badRequest("errors.badRequest");
      const [row] = await db
        .insert(grants)
        .values({ ...candidate, userId: actor.userId, automationId: id })
        .onConflictDoNothing()
        .returning();
      if (!row) throw DomainError.conflict("errors.conflict");
      recordAuditDiff({ after: row });
      return dto(row);
    },
    async remove(actor: AuthzSnapshot, { id, grantId }: { id: number; grantId: number }) {
      const [row] = await db
        .delete(grants)
        .where(
          and(eq(grants.userId, actor.userId), eq(grants.id, grantId), eq(grants.automationId, id)),
        )
        .returning();
      if (!row) throw DomainError.notFound("errors.notFound");
      recordAuditDiff({ before: row });
      return { deleted: true as const };
    },
  };
}
