import { schema, type DatabaseTransaction } from "@tenson/db";
import {
  hasPermissions,
  PERMISSIONS,
  type AuthzSnapshot,
  type PermissionCode,
} from "@tenson/shared";
import { and, arrayContains, arrayOverlaps, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime";
import { recordAuditDiff } from "../../../middlewares/audit";
import { loadRoleBindingsByRoleId } from "../../authz/bindings";
import { assertPermissionsWithinActorScope } from "../../authz/governance";
import { assertRoleGovernableByActor } from "../../authz/service";
import { builtinPolicies } from "../builtins";
import { reviewPolicy } from "../department-audit";
import { knowledgeScope } from "../knowledge/access";
import { loadSceneSettings, validateAssignments } from "../models/scenes";
import { readConfig } from "../sandbox/config";
import { departmentAudit } from "../skills/builtins";
import { allowsRole, registeredFor, visibleTo } from "./access";
import type { DefinitionFields } from "./route";

const {
  agentDefinitions: table,
  agentSkills: skills,
  agentMcpServers: servers,
  sysRoles: roles,
  agentKnowledgeBases: bases,
  agentDefinitionKnowledgeBases: links,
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
function dto(row: Row, skillIds: number[], mcpServerIds: number[], knowledgeBaseIds: number[]) {
  const {
    slug,
    name,
    description,
    status,
    isBuiltin,
    systemPrompt,
    tools,
    allowedRoleIds,
    codeModeEnabled,
    departmentAuditSkill,
    delegateAgentSlugs,
    maxDelegationDepth,
    maxDelegationsPerRun,
    stopAfterWrite,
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
    codeModeEnabled,
    departmentAuditSkill,
    delegateAgentSlugs,
    maxDelegationDepth,
    maxDelegationsPerRun,
    stopAfterWrite,
    modelConfig: chatConfig(row),
    skillIds,
    mcpServerIds,
    knowledgeBaseIds,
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

async function checkRoles(
  tx: DatabaseTransaction,
  actor: AuthzSnapshot,
  previous: number[],
  proposed: number[],
) {
  if (!allowsRole(actor, previous) || !allowsRole(actor, proposed))
    throw DomainError.forbidden("errors.forbidden");

  // Dropping a Role must not let an editor take over a restricted definition.
  const ids = actor.isSuperAdmin ? proposed : [...new Set([...previous, ...proposed])];
  if (!ids.length) return;
  const targets = await tx
    .select({ id: roles.id, code: roles.code, dataScope: roles.dataScope })
    .from(roles)
    .where(inArray(roles.id, ids))
    .orderBy(roles.id)
    .for("share");
  if (targets.length !== ids.length || new Set(proposed).size !== proposed.length)
    throw DomainError.badRequest("errors.notFound");
  if (actor.isSuperAdmin) return;
  const bindings = await loadRoleBindingsByRoleId(tx, ids);
  for (const role of targets)
    await assertRoleGovernableByActor(tx, actor, role, bindings.get(role.id));
}

function editableBases(actor: AuthzSnapshot) {
  return hasPermissions(actor.permissions, actor.isSuperAdmin, PERMISSIONS.AGENT_KNOWLEDGE_LIST)
    ? knowledgeScope(actor)
    : sql`false`;
}

async function bindKnowledge(
  tx: DatabaseTransaction,
  actor: AuthzSnapshot,
  definitionId: number,
  ids: number[],
) {
  const current = await tx
    .select({ id: links.knowledgeBaseId })
    .from(links)
    .where(eq(links.definitionId, definitionId))
    .orderBy(links.knowledgeBaseId);
  const previous = current.map((row) => row.id);
  const all = Array.from(new Set([...previous, ...ids]));
  if (!all.length) return previous;
  assertPermissionsWithinActorScope(actor, [PERMISSIONS.AGENT_KNOWLEDGE_LIST]);
  // Verify removals as well. An editor cannot detach a hidden Knowledge Base
  // by submitting only the choices visible in their own Data Scope.
  const allowed = await tx
    .select({ id: bases.id })
    .from(bases)
    .where(and(inArray(bases.id, all), knowledgeScope(actor)))
    .orderBy(bases.id)
    .for("share");
  if (allowed.length !== all.length) throw DomainError.forbidden("errors.knowledgeInvalid");
  const removed = previous.filter((id) => !ids.includes(id));
  const added = ids.filter((id) => !previous.includes(id));
  if (removed.length)
    await tx
      .delete(links)
      .where(and(eq(links.definitionId, definitionId), inArray(links.knowledgeBaseId, removed)));
  if (added.length)
    await tx
      .insert(links)
      .values(added.map((knowledgeBaseId) => ({ definitionId, knowledgeBaseId })));
  return previous;
}

function assertAcyclic(rows: Row[], slug: string, targets: string[]) {
  const graph = new Map(rows.map((row) => [row.slug, row.delegateAgentSlugs]));
  graph.set(slug, targets);
  const visiting = new Set<string>();
  const done = new Set<string>();
  function visit(node: string) {
    if (done.has(node)) return;
    if (visiting.has(node)) throw DomainError.conflict("errors.agentDelegationCycle");
    visiting.add(node);
    for (const next of graph.get(node) ?? []) visit(next);
    visiting.delete(node);
    done.add(node);
  }
  for (const node of graph.keys()) visit(node);
}

export function createDefinitionService(runtime: ApiRuntime) {
  const { db } = runtime;
  const policies = builtinPolicies(runtime);
  function toolPermissions(
    slug: string,
    input: Pick<Row, "tools" | "departmentAuditSkill" | "codeModeEnabled">,
  ) {
    const codes = input.tools.flatMap((name) => {
      const required = policies.get(name);
      if (!required || (name === reviewPolicy.name && slug !== "copilot"))
        throw DomainError.badRequest("errors.badRequest");
      return [...required];
    });
    if (input.codeModeEnabled) codes.push(PERMISSIONS.AGENT_CODE_EXECUTE);
    if (departmentAudit.bound(input)) codes.push(...departmentAudit.requiredPermissions);
    return codes;
  }

  // Use the same permission projection for choices and transactional validation.
  // Disabled bindings still require governance because they can be enabled later.
  function candidatePermissions(
    resources: { agentIds: string[]; permissions: PermissionCode[] }[],
  ) {
    const bindings = new Map<string, PermissionCode[]>();
    for (const resource of resources) {
      for (const slug of resource.agentIds) {
        const codes = bindings.get(slug) ?? [];
        codes.push(...resource.permissions);
        bindings.set(slug, codes);
      }
    }
    return (row: Pick<Row, "slug" | "tools" | "departmentAuditSkill" | "codeModeEnabled">) => [
      ...toolPermissions(row.slug, row),
      ...(bindings.get(row.slug) ?? []),
    ];
  }

  async function checkDelegates(
    tx: DatabaseTransaction,
    actor: AuthzSnapshot,
    rows: Row[],
    proposed: string[],
    previous: string[],
  ) {
    if (!proposed.length && !previous.length) return;
    // Only removed delegates may be disabled or deleted. Govern every active edge on both sides.
    const selected = new Set([...proposed, ...previous]);
    const agents = rows.filter((row) => selected.has(row.slug) && row.status === "active");
    const targets = agents.map((row) => row.slug);
    if (proposed.some((slug) => !targets.includes(slug)))
      throw DomainError.badRequest("errors.agentDelegationUnavailable");
    if (actor.isSuperAdmin || !targets.length) return;
    if (agents.some((row) => !allowsRole(actor, row.allowedRoleIds)))
      throw DomainError.forbidden("errors.forbidden");
    const bindings = (r: Resource) =>
      tx
        .select({ agentIds: r.agentIds, permissions: r.requiredPermissions })
        .from(r)
        .where(arrayOverlaps(r.agentIds, targets))
        .orderBy(r.id)
        .for("share");
    const permissions = candidatePermissions([
      ...(await bindings(skills)),
      ...(await bindings(servers)),
    ]);
    assertPermissionsWithinActorScope(actor, agents.flatMap(permissions));
  }

  async function list(actor: AuthzSnapshot) {
    const bindings = (r: Resource) =>
      db.select({ id: r.id, agentIds: r.agentIds }).from(r).orderBy(r.id);
    const [rows, skillRows, serverRows, knowledgeRows] = await Promise.all([
      db
        .select()
        .from(table)
        .where(registeredFor(actor))
        .orderBy(desc(table.isBuiltin), table.name),
      bindings(skills),
      bindings(servers),
      db
        .select({ definitionId: links.definitionId, id: bases.id })
        .from(links)
        .innerJoin(bases, eq(links.knowledgeBaseId, bases.id))
        .where(editableBases(actor))
        .orderBy(bases.id),
    ]);
    const byDefinition = Map.groupBy(knowledgeRows, (row) => row.definitionId);
    return rows.map((row) =>
      dto(
        row,
        skillRows.filter((r) => r.agentIds.includes(row.slug)).map((r) => r.id),
        serverRows.filter((r) => r.agentIds.includes(row.slug)).map((r) => r.id),
        byDefinition.get(row.id)?.map((r) => r.id) ?? [],
      ),
    );
  }

  async function choices(actor: AuthzSnapshot) {
    const allowed = (codes: readonly PermissionCode[]) =>
      hasPermissions(actor.permissions, actor.isSuperAdmin, codes, "ALL");
    async function resources(r: Resource) {
      return db
        .select({
          id: r.id,
          name: r.name,
          agentIds: r.agentIds,
          permissions: r.requiredPermissions,
        })
        .from(r)
        .orderBy(r.name);
    }
    const [roleOptions, skillOptions, mcpServers, catalog, knowledgeBases, candidates] =
      await Promise.all([
        db.select({ id: roles.id, name: roles.name }).from(roles).orderBy(roles.name),
        resources(skills),
        resources(servers),
        loadSceneSettings(db),
        db
          .select({ id: bases.id, name: bases.name })
          .from(bases)
          .where(editableBases(actor))
          .orderBy(bases.name),
        db
          .select({
            slug: table.slug,
            name: table.name,
            tools: table.tools,
            codeModeEnabled: table.codeModeEnabled,
            departmentAuditSkill: table.departmentAuditSkill,
          })
          .from(table)
          .where(visibleTo(actor))
          .orderBy(table.name),
      ]);
    const permissions = candidatePermissions([...skillOptions, ...mcpServers]);
    const choicesFor = (rows: typeof skillOptions) =>
      rows.filter((r) => allowed(r.permissions)).map(({ id, name }) => ({ id, name }));
    return {
      agents: candidates
        .filter((row) => allowed(permissions(row)))
        .map(({ slug, name }) => ({ slug, name, status: "active" as const })),
      roles: roleOptions,
      skills: choicesFor(skillOptions),
      mcpServers: choicesFor(mcpServers),
      knowledgeBases,
      tools: Array.from(policies)
        .filter(([, codes]) => allowed(codes))
        .map(([name]) => name),
      sandboxEnabled: (await readConfig(db)).mode !== "disabled",
      codeModeEnabled: allowed([PERMISSIONS.AGENT_CODE_EXECUTE]),
      departmentAuditSkill: allowed(departmentAudit.requiredPermissions),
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
      // Lock in a stable order before reading any edge. Concurrent edits to
      // different parents must not both validate against the old graph.
      const rows = await tx
        .select()
        .from(table)
        .where(isNull(table.deletedAt))
        .orderBy(table.slug)
        .for("update");
      const prior = rows.find((row) => row.slug === slug);
      if (operation === "create" && prior) throw DomainError.conflict("errors.conflict");
      if (operation !== "create" && !prior) throw DomainError.notFound("errors.notFound");
      if (prior?.isBuiltin) {
        if (!actor.isSuperAdmin) throw DomainError.forbidden("errors.forbidden");
        if (
          !input ||
          input.status !== "active" ||
          input.allowedRoleIds.length ||
          input.name !== prior.name
        )
          throw DomainError.conflict("errors.conflict");
      }
      await checkRoles(tx, actor, prior?.allowedRoleIds ?? [], input?.allowedRoleIds ?? []);
      if (prior) assertPermissionsWithinActorScope(actor, toolPermissions(slug, prior));
      if (
        operation === "delete" &&
        (await tx.$count(schema.agentAutomations, eq(schema.agentAutomations.agentSlug, slug)))
      ) {
        throw DomainError.conflict("errors.agentAutomationInUse");
      }
      if (input) {
        assertPermissionsWithinActorScope(actor, toolPermissions(slug, input));
        assertAcyclic(rows, slug, input.delegateAgentSlugs);
      }
      await checkDelegates(
        tx,
        actor,
        rows,
        input?.delegateAgentSlugs ?? [],
        prior?.delegateAgentSlugs ?? [],
      );
      let oldBases: number[];
      let after: ReturnType<typeof dto> | null = null;
      if (input) {
        const { modelConfig, skillIds, mcpServerIds, knowledgeBaseIds, ...data } = input;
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
        oldBases = await bindKnowledge(tx, actor, saved.id, knowledgeBaseIds);
        after = dto(saved, skillIds, mcpServerIds, knowledgeBaseIds);
      } else {
        oldBases = await bindKnowledge(tx, actor, prior!.id, []);
        await tx
          .update(table)
          .set({
            delegateAgentSlugs: sql`array_remove(${table.delegateAgentSlugs}, ${slug})`,
            updatedAt: new Date(),
          })
          .where(arrayContains(table.delegateAgentSlugs, [slug]));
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
      return { before: prior ? dto(prior, oldSkills, oldServers, oldBases) : null, after };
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
