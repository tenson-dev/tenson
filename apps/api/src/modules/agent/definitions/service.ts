import { departmentAuditPermissions } from "@tenson/agent/server";
import { schema, type DatabaseTransaction } from "@tenson/db";
import { hasPermissions, type AuthzSnapshot, type PermissionCode } from "@tenson/shared";
import { and, arrayContains, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime";
import { recordAuditDiff } from "../../../middlewares/audit";
import { assertPermissionsWithinActorScope } from "../../authz/governance";
import { builtinPolicies } from "../builtins";
import { reviewPolicy } from "../department-audit";
import { loadSceneSettings, validateAssignments } from "../models/scenes";
import type { DefinitionFields } from "./route";

const {
  agentDefinitions: table,
  agentSkills: skills,
  agentMcpServers: servers,
  sysRoles: roles,
} = schema;
type Row = typeof table.$inferSelect;
type Resource = typeof skills | typeof servers;

export function chatConfig({
  modelId,
  api,
  reasoningEffort,
  fallbackModelIds,
  attemptTimeoutMs,
}: Row) {
  return modelId && api
    ? { modelId, api, reasoningEffort, fallbackModelIds, attemptTimeoutMs }
    : null;
}
function dto(row: Row, skillIds: number[], mcpServerIds: number[]) {
  const {
    slug,
    name,
    description,
    status,
    isBuiltin,
    systemPrompt,
    tools,
    allowedRoleIds,
    departmentAuditSkill,
  } = row;
  return {
    slug,
    name,
    description,
    status,
    isBuiltin,
    systemPrompt,
    tools,
    allowedRoleIds,
    departmentAuditSkill,
    modelConfig: chatConfig(row),
    skillIds,
    mcpServerIds,
  };
}
function snapshot({ systemPrompt, ...rest }: ReturnType<typeof dto>) {
  return { ...rest, promptLength: systemPrompt.length };
}

// Each binding lives on its resource. Lock both the old and proposed sets before
// checking scope so removing a restricted resource cannot bypass the same guard.
async function bind(
  tx: DatabaseTransaction,
  actor: AuthzSnapshot,
  resource: Resource,
  slug: string,
  ids: number[],
) {
  const rows = await tx
    .select({
      id: resource.id,
      agentIds: resource.agentIds,
      permissions: resource.requiredPermissions,
    })
    .from(resource)
    .where(or(arrayContains(resource.agentIds, [slug]), inArray(resource.id, ids)))
    .orderBy(resource.id)
    .for("update");
  assertPermissionsWithinActorScope(
    actor,
    rows.flatMap((r) => r.permissions),
  );
  const selected = new Set(ids);
  const current = rows.filter((r) => r.agentIds.includes(slug)).map((r) => r.id);
  if (rows.filter((r) => selected.has(r.id)).length !== ids.length)
    throw DomainError.badRequest("errors.notFound");
  const additions = rows
    .filter((r) => selected.has(r.id) && !r.agentIds.includes(slug))
    .map((r) => r.id);
  const removals = current.filter((id) => !selected.has(id));
  if (additions.length)
    await tx
      .update(resource)
      .set({ agentIds: sql`array_append(${resource.agentIds},${slug})`, updatedAt: new Date() })
      .where(inArray(resource.id, additions));
  if (removals.length)
    await tx
      .update(resource)
      .set({ agentIds: sql`array_remove(${resource.agentIds},${slug})`, updatedAt: new Date() })
      .where(inArray(resource.id, removals));
  return current;
}

export function createDefinitionService(runtime: ApiRuntime) {
  const { db } = runtime;
  const policies = builtinPolicies(runtime);
  function checkTools(
    actor: AuthzSnapshot,
    slug: string,
    input: Pick<Row, "tools" | "departmentAuditSkill">,
  ) {
    const codes = input.tools.flatMap((name) => {
      const required = policies.get(name);
      if (!required || (name === reviewPolicy.name && slug !== "copilot"))
        throw DomainError.badRequest("errors.badRequest");
      return [...required];
    });
    if (input.departmentAuditSkill) codes.push(...departmentAuditPermissions);
    assertPermissionsWithinActorScope(actor, codes);
  }

  async function list() {
    const bindings = (r: Resource) =>
      db.select({ id: r.id, agentIds: r.agentIds }).from(r).orderBy(r.id);
    const [rows, skillRows, serverRows] = await Promise.all([
      db
        .select()
        .from(table)
        .where(isNull(table.deletedAt))
        .orderBy(desc(table.isBuiltin), table.name),
      bindings(skills),
      bindings(servers),
    ]);
    return rows.map((row) =>
      dto(
        row,
        skillRows.filter((r) => r.agentIds.includes(row.slug)).map((r) => r.id),
        serverRows.filter((r) => r.agentIds.includes(row.slug)).map((r) => r.id),
      ),
    );
  }

  async function choices(actor: AuthzSnapshot) {
    const allowed = (codes: readonly PermissionCode[]) =>
      hasPermissions(actor.permissions, actor.isSuperAdmin, codes, "ALL");
    async function resources(r: Resource) {
      const rows = await db
        .select({ id: r.id, name: r.name, permissions: r.requiredPermissions })
        .from(r)
        .orderBy(r.name);
      return rows.filter((r) => allowed(r.permissions)).map(({ id, name }) => ({ id, name }));
    }
    const [roleOptions, skillOptions, mcpServers, catalog] = await Promise.all([
      db.select({ id: roles.id, name: roles.name }).from(roles).orderBy(roles.name),
      resources(skills),
      resources(servers),
      loadSceneSettings(db),
    ]);
    return {
      roles: roleOptions,
      skills: skillOptions,
      mcpServers,
      tools: Array.from(policies)
        .filter(([, codes]) => allowed(codes))
        .map(([name]) => name),
      departmentAuditSkill: allowed(departmentAuditPermissions),
      models: catalog.models
        .filter((m) => m.type === "llm")
        .map(({ id, name, displayName, provider }) => ({ id, name, displayName, provider })),
      reasoningEfforts: catalog.reasoningEfforts,
    };
  }

  async function write(
    actor: AuthzSnapshot,
    slug: string,
    ...[operation, input]:
      | [operation: "create" | "update", input: DefinitionFields]
      | [operation: "delete"]
  ) {
    const result = await db.transaction(async (tx) => {
      const [prior] = await tx
        .select()
        .from(table)
        .where(and(eq(table.slug, slug), isNull(table.deletedAt)))
        .for("update");
      if (operation === "create" && prior) throw DomainError.conflict("errors.conflict");
      if (operation !== "create" && !prior) throw DomainError.notFound("errors.notFound");
      if (
        prior?.isBuiltin &&
        (!input ||
          input.status !== "active" ||
          input.allowedRoleIds.length ||
          input.name !== prior.name)
      )
        throw DomainError.conflict("errors.conflict");
      if (prior) checkTools(actor, slug, prior);
      let after: ReturnType<typeof dto> | null = null;
      if (input) {
        checkTools(actor, slug, input);
        const { modelConfig, skillIds, mcpServerIds, ...data } = input;
        if (data.allowedRoleIds.length) {
          const found = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(inArray(roles.id, data.allowedRoleIds))
            .for("share");
          if (found.length !== data.allowedRoleIds.length)
            throw DomainError.badRequest("errors.notFound");
        }
        if (modelConfig)
          await validateAssignments(tx, [{ slot: "chat", ...modelConfig, samplePercent: null }]);
        const values = {
          ...data,
          ...(modelConfig
            ? {
                modelId: modelConfig.modelId,
                api: modelConfig.api,
                reasoningEffort: modelConfig.reasoningEffort,
                fallbackModelIds: modelConfig.fallbackModelIds ?? [],
                attemptTimeoutMs: modelConfig.attemptTimeoutMs ?? null,
              }
            : {
                modelId: null,
                api: null,
                reasoningEffort: null,
                fallbackModelIds: [],
                attemptTimeoutMs: null,
              }),
        };
        const [saved] = prior
          ? await tx
              .update(table)
              .set({ ...values, updatedAt: new Date() })
              .where(eq(table.id, prior.id))
              .returning()
          : await tx
              .insert(table)
              .values({ ...values, slug, createdBy: actor.userId })
              .onConflictDoNothing()
              .returning();
        if (!saved) throw DomainError.conflict("errors.conflict");
        after = dto(saved, skillIds, mcpServerIds);
      } else {
        await tx
          .update(table)
          .set({
            deletedAt: new Date(),
            updatedAt: new Date(),
            status: "disabled",
            modelId: null,
            api: null,
            reasoningEffort: null,
            fallbackModelIds: [],
            attemptTimeoutMs: null,
          })
          .where(eq(table.slug, slug));
      }
      const oldSkills = await bind(tx, actor, skills, slug, input?.skillIds ?? []);
      const oldServers = await bind(tx, actor, servers, slug, input?.mcpServerIds ?? []);
      return { before: prior ? dto(prior, oldSkills, oldServers) : null, after };
    });
    recordAuditDiff({
      before: result.before && snapshot(result.before),
      after: result.after && snapshot(result.after),
      meta: { promptChanged: result.before?.systemPrompt !== result.after?.systemPrompt },
    });
    return result.after;
  }
  return { list, choices, write };
}
