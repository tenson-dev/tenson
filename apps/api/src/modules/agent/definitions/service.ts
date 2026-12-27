import { isDeepStrictEqual } from "node:util";

import { schema, type DatabaseTransaction } from "@tenson/db";
import {
  hasPermissions,
  PERMISSIONS,
  type AuthzSnapshot,
  type PermissionCode,
} from "@tenson/shared";
import { diffArrays } from "diff";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { DomainError, type ErrorMessageKey } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { recordAuditDiff } from "../../../middlewares/audit";
import { loadRoleBindingsByRoleId } from "../../authz/bindings";
import { assertPermissionsWithinActorScope } from "../../authz/governance";
import { assertRoleGovernableByActor } from "../../authz/service";
import { knowledgeScope } from "../knowledge/access";
import { loadSceneSettings, validateAssignments } from "../models/scenes";
import { readConfig } from "../sandbox/config";
import { departmentAudit } from "../skills/builtins";
import { builtinPolicies } from "../tools/builtins";
import { reviewPolicy } from "../tools/department-audit";
import { allowsRole, chatConfig, publishedAgents, registeredFor, visibleTo } from "./access";
import type { DefinitionFields, Metadata } from "./route";

const {
  agentDefinitions: table,
  agentSkills: skills,
  agentMcpServers: servers,
  sysRoles: roles,
  agentKnowledgeBases: bases,
  agentDefinitionVersions: versions,
} = schema;
type Row = typeof table.$inferSelect;
type Version = typeof versions.$inferSelect;
type Config = NonNullable<Row["draft"]>;
type Resource = typeof skills | typeof servers;

type Issue = {
  field: string;
  reason: ErrorMessageKey;
  params?: DomainError["messageParams"];
  reference?: string;
};
export class DriftError extends Error {
  constructor(readonly issues: Issue[]) {
    super("Agent Definition drift");
  }
}

function configOf(value: Version | Config): Config {
  if (!("definitionId" in value)) return value;
  const {
    id: _id,
    definitionId: _owner,
    versionNumber: _number,
    releaseNote: _note,
    rolledBackFromVersion: _source,
    createdBy: _actor,
    createdAt: _date,
    ...config
  } = value;
  return config;
}
function fromInput({
  mode: _mode,
  releaseNote: _note,
  name: _name,
  description: _description,
  status: _status,
  allowedRoleIds: _roles,
  modelConfig,
  ...fields
}: DefinitionFields): Config {
  return {
    ...fields,
    modelId: modelConfig?.modelId ?? null,
    modelName: null,
    api: modelConfig?.api ?? null,
    reasoningEffort: modelConfig?.reasoningEffort ?? null,
    fallbackModelIds: modelConfig?.fallbackModelIds ?? [],
    attemptTimeoutMs: modelConfig?.attemptTimeoutMs ?? null,
    bindingSnapshots: { models: {}, skills: {}, knowledgeBases: {}, mcpServers: {} },
  };
}
function project(config: Config, visible: Set<number> | null) {
  const {
    modelId: _id,
    api: _api,
    reasoningEffort: _effort,
    fallbackModelIds: _fallback,
    attemptTimeoutMs: _timeout,
    ...fields
  } = configOf(config);
  if (visible) {
    fields.knowledgeBaseIds = fields.knowledgeBaseIds.filter((id) => visible.has(id));
    fields.bindingSnapshots = {
      ...fields.bindingSnapshots,
      knowledgeBases: Object.fromEntries(
        Object.entries(fields.bindingSnapshots.knowledgeBases).filter(([id]) =>
          visible.has(Number(id)),
        ),
      ),
    };
  }
  return { ...fields, modelConfig: chatConfig(config) };
}
function info({
  versionNumber,
  createdBy,
  createdAt,
  rolledBackFromVersion,
  releaseNote,
}: Version) {
  return {
    versionNumber,
    createdBy,
    createdAt: createdAt.toISOString(),
    rolledBackFromVersion,
    releaseNote,
  };
}
function dto(
  { slug, name, description, status, isBuiltin, allowedRoleIds, draft }: Row,
  published: Version | null,
  visible: Set<number> | null,
) {
  return {
    slug,
    name,
    description,
    status,
    isBuiltin,
    allowedRoleIds,
    draft: draft && project(draft, visible),
    publishedVersion: published && { ...info(published), config: project(published, visible) },
  };
}
function snapshot(row: Row, version: Version | null) {
  const { slug, name, description, status, allowedRoleIds } = row;
  const config = row.draft ?? version;
  return {
    slug,
    name,
    description,
    status,
    allowedRoleIds,
    versionNumber: version?.versionNumber,
    hasDraft: !!row.draft,
    promptLength: config?.systemPrompt.length,
    skillIds: config?.skillIds,
    mcpServerIds: config?.mcpServerIds,
    knowledgeBaseIds: config?.knowledgeBaseIds,
    tools: config?.tools,
    delegateAgentSlugs: config?.delegateAgentSlugs,
    maxDelegationDepth: config?.maxDelegationDepth,
    maxDelegationsPerRun: config?.maxDelegationsPerRun,
  };
}

export function compareConfigs(
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
) {
  const lines = (value: string) => (value === "" ? [] : value.split("\n"));
  const systemPrompt = diffArrays(lines(before.systemPrompt), lines(after.systemPrompt)).flatMap(
    (change) => {
      const kind = change.added
        ? ("added" as const)
        : change.removed
          ? ("removed" as const)
          : ("unchanged" as const);
      return change.value.map((line) => ({ kind, line }));
    },
  );
  const fields = (Object.keys(before) as (keyof typeof before)[]).flatMap((field) =>
    field === "systemPrompt" ||
    field === "bindingSnapshots" ||
    isDeepStrictEqual(before[field], after[field])
      ? []
      : [{ field, before: before[field], after: after[field] }],
  );
  return { fields, systemPrompt, before: before.bindingSnapshots, after: after.bindingSnapshots };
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

function assertAcyclic(
  rows: { slug: string; delegateAgentSlugs: string[] }[],
  slug: string,
  targets: string[],
) {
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
    input: Pick<Config, "tools" | "departmentAuditSkill" | "codeModeEnabled">,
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

  async function visibleIds(actor: AuthzSnapshot) {
    if (actor.isSuperAdmin) return null;
    return new Set(
      (await db.select({ id: bases.id }).from(bases).where(editableBases(actor))).map((r) => r.id),
    );
  }
  async function list(actor: AuthzSnapshot) {
    const [rows, visible] = await Promise.all([
      db
        .select({ row: table, published: versions })
        .from(table)
        .leftJoin(versions, eq(table.publishedVersionId, versions.id))
        .where(registeredFor(actor))
        .orderBy(desc(table.isBuiltin), table.name),
      visibleIds(actor),
    ]);
    return rows.map(({ row, published }) => dto(row, published, visible));
  }
  async function lookup(actor: AuthzSnapshot, slug: string) {
    const [row] = await db
      .select()
      .from(table)
      .where(and(eq(table.slug, slug), registeredFor(actor)));
    if (!row) throw DomainError.notFound("errors.notFound");
    return row;
  }
  async function history(actor: AuthzSnapshot, slug: string) {
    const row = await lookup(actor, slug);
    return db
      .select({
        versionNumber: versions.versionNumber,
        createdBy: versions.createdBy,
        createdAt: versions.createdAt,
        rolledBackFromVersion: versions.rolledBackFromVersion,
        releaseNote: versions.releaseNote,
      })
      .from(versions)
      .where(eq(versions.definitionId, row.id))
      .orderBy(desc(versions.versionNumber))
      .then((rows) => rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })));
  }
  async function readVersion(
    client: Pick<DatabaseTransaction, "select">,
    id: number,
    number: number,
  ) {
    const [v] = await client
      .select()
      .from(versions)
      .where(and(eq(versions.definitionId, id), eq(versions.versionNumber, number)));
    if (!v) throw DomainError.notFound("errors.notFound");
    return v;
  }
  async function detail(actor: AuthzSnapshot, slug: string, number: number) {
    const row = await lookup(actor, slug);
    const v = await readVersion(db, row.id, number);
    return { ...info(v), config: project(v, await visibleIds(actor)) };
  }
  async function diff(
    actor: AuthzSnapshot,
    slug: string,
    from: number | "draft",
    to: number | "draft",
  ) {
    const row = await lookup(actor, slug);
    const visible = await visibleIds(actor);
    async function read(target: number | "draft") {
      const config = target === "draft" ? row.draft : await readVersion(db, row.id, target);
      if (!config) throw DomainError.notFound("errors.notFound");
      return project(config, visible);
    }
    return compareConfigs(await read(from), await read(to));
  }

  async function choices(actor: AuthzSnapshot) {
    const allowed = (codes: readonly PermissionCode[]) =>
      hasPermissions(actor.permissions, actor.isSuperAdmin, codes, "ALL");
    async function resources(r: Resource) {
      return db
        .select({
          id: r.id,
          name: r.name,
          status: r.status,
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
        publishedAgents(db).where(visibleTo(actor)).orderBy(table.name),
      ]);
    const permissions = (row: (typeof candidates)[number]) => [
      ...toolPermissions(row.slug, row),
      ...skillOptions.filter((r) => row.skillIds.includes(r.id)).flatMap((r) => r.permissions),
      ...mcpServers.filter((r) => row.mcpServerIds.includes(r.id)).flatMap((r) => r.permissions),
    ];
    const choicesFor = (rows: typeof skillOptions) =>
      rows
        .filter((r) => r.status === "active" && allowed(r.permissions))
        .map(({ id, name }) => ({ id, name }));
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
        .map(({ id, name, displayName, provider, api }) => ({
          id,
          name,
          displayName,
          provider,
          api,
        })),
      reasoningEfforts: catalog.reasoningEfforts,
    };
  }

  async function lockDefinition(tx: DatabaseTransaction, slug: string) {
    // Serialize edits to the delegation graph before reading any published edge.
    await tx
      .select({ id: table.id })
      .from(table)
      .where(isNull(table.deletedAt))
      .orderBy(table.slug)
      .for("update");
    const [prior] = await tx
      .select()
      .from(table)
      .where(and(eq(table.slug, slug), isNull(table.deletedAt)));
    return prior;
  }

  async function readPublication(tx: DatabaseTransaction, prior: Row | undefined) {
    const published = await tx
      .select({
        slug: table.slug,
        status: table.status,
        allowedRoleIds: table.allowedRoleIds,
        tools: versions.tools,
        codeModeEnabled: versions.codeModeEnabled,
        departmentAuditSkill: versions.departmentAuditSkill,
        delegateAgentSlugs: versions.delegateAgentSlugs,
        skillIds: versions.skillIds,
        mcpServerIds: versions.mcpServerIds,
        knowledgeBaseIds: versions.knowledgeBaseIds,
      })
      .from(table)
      .innerJoin(versions, eq(table.publishedVersionId, versions.id))
      .where(isNull(table.deletedAt));
    const [live] = prior?.publishedVersionId
      ? await tx.select().from(versions).where(eq(versions.id, prior.publishedVersionId))
      : [];
    return { published, live };
  }

  // Deleting an Agent Definition revokes its published capabilities and requires the
  // same authority over them as an edit, including capabilities reached by delegation.
  async function checkCapabilities(
    tx: DatabaseTransaction,
    actor: AuthzSnapshot,
    slug: string,
    { published, live }: Awaited<ReturnType<typeof readPublication>>,
    candidate: Config | null,
    previousBases: number[],
    reject: (field: string, error: DomainError, reference?: string) => void,
  ) {
    const scope = (field: string, codes: readonly PermissionCode[], reference?: string) => {
      try {
        assertPermissionsWithinActorScope(actor, codes);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        reject(field, error, reference);
      }
    };
    function checkTools(target: string, config: Parameters<typeof toolPermissions>[1]) {
      try {
        scope("tools", toolPermissions(target, config), target);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        reject("tools", error, target);
      }
    }
    if (live) checkTools(slug, live);
    if (candidate) {
      checkTools(slug, candidate);
      try {
        assertAcyclic(published, slug, candidate.delegateAgentSlugs);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        reject("delegateAgentSlugs", error);
      }
    }
    const delegates = published.filter(
      (row) =>
        row.status === "active" &&
        (candidate?.delegateAgentSlugs.includes(row.slug) ||
          live?.delegateAgentSlugs.includes(row.slug)),
    );
    for (const target of candidate?.delegateAgentSlugs ?? []) {
      if (!delegates.some((row) => row.slug === target))
        reject(
          "delegateAgentSlugs",
          DomainError.badRequest("errors.agentDelegationUnavailable"),
          target,
        );
    }
    for (const target of delegates) {
      if (!allowsRole(actor, target.allowedRoleIds))
        reject("delegateAgentSlugs", DomainError.forbidden("errors.forbidden"), target.slug);
      checkTools(target.slug, target);
    }
    const governed = [...delegates, ...(live ? [live] : []), ...(candidate ? [candidate] : [])];
    async function resources(resource: Resource, field: "skillIds" | "mcpServerIds") {
      const ids = [...new Set(governed.flatMap((row) => row[field]))];
      const entries = await tx
        .select({
          id: resource.id,
          name: resource.name,
          status: resource.status,
          permissions: resource.requiredPermissions,
        })
        .from(resource)
        .where(inArray(resource.id, ids))
        .orderBy(resource.id)
        .for("share");
      for (const row of entries) scope(field, row.permissions, String(row.id));
      const selected = candidate?.[field] ?? [];
      for (const id of selected) {
        const entry = entries.find((row) => row.id === id);
        if (!entry) reject(field, DomainError.badRequest("errors.notFound"), String(id));
        else if (entry.status !== "active")
          reject(
            field,
            DomainError.badRequest("errors.agentDefinitionResourceDisabled"),
            String(id),
          );
      }
      return Object.fromEntries(
        entries.filter((row) => selected.includes(row.id)).map((row) => [row.id, row.name]),
      );
    }
    const skillLabels = await resources(skills, "skillIds");
    const serverLabels = await resources(servers, "mcpServerIds");
    // A projected draft hides out-of-scope bases. An edit must not silently remove them.
    const baseIds = [
      ...new Set([...previousBases, ...governed.flatMap((row) => row.knowledgeBaseIds)]),
    ];
    const existing = await tx
      .select({ id: bases.id, name: bases.name })
      .from(bases)
      .where(inArray(bases.id, baseIds))
      .orderBy(bases.id)
      .for("share");
    const permitted = await tx
      .select({ id: bases.id })
      .from(bases)
      .where(and(inArray(bases.id, baseIds), editableBases(actor)));
    for (const id of baseIds) {
      if (
        !permitted.some((row) => row.id === id) &&
        (existing.some((row) => row.id === id) || candidate?.knowledgeBaseIds.includes(id))
      )
        reject(
          "knowledgeBaseIds",
          DomainError.forbidden("errors.knowledgeInvalid"),
          actor.isSuperAdmin ? String(id) : undefined,
        );
    }
    return { skillLabels, serverLabels, existing };
  }

  async function remove(actor: AuthzSnapshot, slug: string): Promise<void> {
    const before = await db.transaction(async (tx) => {
      const prior = await lockDefinition(tx, slug);
      if (!prior) throw DomainError.notFound("errors.notFound");
      if (prior.isBuiltin && !actor.isSuperAdmin) throw DomainError.forbidden("errors.forbidden");
      if (prior.isBuiltin) throw DomainError.conflict("errors.conflict");
      await checkRoles(tx, actor, prior.allowedRoleIds, prior.allowedRoleIds);
      const publication = await readPublication(tx, prior);
      if (await tx.$count(schema.agentAutomations, eq(schema.agentAutomations.agentSlug, slug)))
        throw DomainError.conflict("errors.agentAutomationInUse");
      await checkCapabilities(tx, actor, slug, publication, null, [], (_field, error) => {
        throw error;
      });
      await tx
        .update(table)
        .set({ deletedAt: new Date(), updatedAt: new Date(), status: "disabled", draft: null })
        .where(eq(table.slug, slug));
      return snapshot(prior, publication.live ?? null);
    });
    recordAuditDiff({ before, after: null, meta: { operation: "delete" } });
  }

  async function write(
    actor: AuthzSnapshot,
    slug: string,
    ...[operation, input]:
      | ["create" | "update", DefinitionFields]
      | ["metadata", Partial<Metadata>]
      | ["publish", { releaseNote: string }]
      | ["rollback", { versionNumber: number; releaseNote: string }]
      | ["load", { versionNumber: number }]
      | ["discard"]
  ): Promise<ReturnType<typeof dto>> {
    const result = await db.transaction(async (tx) => {
      const prior = await lockDefinition(tx, slug);
      if (operation === "create" && prior) throw DomainError.conflict("errors.conflict");
      if (prior?.isBuiltin && !actor.isSuperAdmin) throw DomainError.forbidden("errors.forbidden");
      let metadata: Metadata;
      if (!prior) {
        if (operation !== "create") throw DomainError.notFound("errors.notFound");
        const { name, description, status, allowedRoleIds } = input;
        metadata = { name, description, status, allowedRoleIds };
      } else {
        const changes = operation === "metadata" || operation === "update" ? input : undefined;
        metadata = {
          name: changes?.name ?? prior.name,
          description: changes?.description ?? prior.description,
          status: changes?.status ?? prior.status,
          allowedRoleIds: changes?.allowedRoleIds ?? prior.allowedRoleIds,
        };
      }
      if (
        prior?.isBuiltin &&
        (metadata.name !== prior.name ||
          metadata.status !== "active" ||
          metadata.allowedRoleIds.length)
      )
        throw DomainError.conflict("errors.conflict");
      if (prior && !allowsRole(actor, prior.allowedRoleIds))
        throw DomainError.forbidden("errors.forbidden");
      const issues: Issue[] = [];
      function reject(field: string, error: DomainError, reference?: string) {
        if (operation !== "rollback") throw error;
        issues.push({ field, reason: error.messageKey, params: error.messageParams, reference });
      }
      try {
        await checkRoles(tx, actor, prior?.allowedRoleIds ?? [], metadata.allowedRoleIds);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        reject("allowedRoleIds", error);
      }
      const publication = await readPublication(tx, prior);
      const { live } = publication;
      const before = prior ? snapshot(prior, live ?? null) : null;
      let draft = prior?.draft ?? null;
      let candidate: Config | null = null;
      let publish = false;
      let note = "";
      let rolledBackFromVersion: number | null = null;
      switch (operation) {
        case "metadata":
          // Metadata is applied below without changing the draft or publishing a version.
          break;
        case "create":
        case "update":
          candidate = fromInput(input);
          publish = input.mode === "publish";
          note = input.releaseNote;
          break;
        case "publish":
          if (!draft) throw DomainError.conflict("errors.conflict");
          candidate = draft;
          publish = true;
          note = input.releaseNote;
          break;
        case "rollback":
          candidate = configOf(await readVersion(tx, prior!.id, input.versionNumber));
          publish = true;
          rolledBackFromVersion = input.versionNumber;
          note = input.releaseNote;
          break;
        case "load":
          // Repair preserves even missing references. Loading cannot grant runtime access.
          draft = configOf(await readVersion(tx, prior!.id, input.versionNumber));
          break;
        case "discard":
          draft = null;
          break;
      }
      const previousBases = operation === "update" ? (prior?.draft?.knowledgeBaseIds ?? []) : [];
      const { skillLabels, serverLabels, existing } = await checkCapabilities(
        tx,
        actor,
        slug,
        publication,
        candidate,
        previousBases,
        reject,
      );
      if (candidate) {
        const config = chatConfig(candidate);
        let catalog: (typeof schema.agentModels.$inferSelect)[] = [];
        if (config) {
          try {
            catalog = await validateAssignments(tx, [
              { slot: "chat", ...config, samplePercent: null },
            ]);
          } catch (error) {
            if (!(error instanceof DomainError) || operation !== "rollback") throw error;
            const modelIds = [config.modelId, ...config.fallbackModelIds];
            const models = schema.agentModels;
            const enabled = await tx
              .select({ id: models.id })
              .from(models)
              .where(and(inArray(models.id, modelIds), eq(models.enabled, true)));
            const missing = modelIds.filter((id) => !enabled.some((row) => row.id === id));
            for (const id of missing.length ? missing : [config.modelId])
              reject("modelConfig", error, id);
          }
        }
        candidate.modelName = catalog.find((row) => row.id === config?.modelId)?.name ?? null;
        candidate.bindingSnapshots = {
          models: Object.fromEntries(catalog.map((m) => [m.id, m.displayName || m.name])),
          skills: skillLabels,
          mcpServers: serverLabels,
          knowledgeBases: Object.fromEntries(
            existing
              .filter((b) => candidate.knowledgeBaseIds.includes(b.id))
              .map((b) => [b.id, b.name]),
          ),
        };
        if (!publish) draft = candidate;
      }
      if (issues.length) throw new DriftError(issues);
      const [identity] = prior
        ? [prior]
        : await tx
            .insert(table)
            .values({ ...metadata, slug, createdBy: actor.userId })
            .onConflictDoNothing()
            .returning();
      if (!identity) throw DomainError.conflict("errors.conflict");
      let version = live ?? null;
      let event = null;
      if (publish && candidate) {
        const versionNumber = (live?.versionNumber ?? 0) + 1;
        const [created] = await tx
          .insert(versions)
          .values({
            ...candidate,
            definitionId: identity.id,
            versionNumber,
            rolledBackFromVersion,
            releaseNote: note,
            createdBy: actor.userId,
          })
          .returning();
        version = created!;
        // Rolling back the live version does not consume an unrelated working draft.
        if (operation !== "rollback") draft = null;
        event = {
          definitionId: identity.id,
          slug,
          versionNumber,
          rolledBackFromVersion,
          actorId: actor.userId,
        };
      }
      const [saved] = await tx
        .update(table)
        .set({ ...metadata, draft, publishedVersionId: version?.id ?? null, updatedAt: new Date() })
        .where(eq(table.id, identity.id))
        .returning();
      return { before, after: snapshot(saved!, version), data: { row: saved!, version }, event };
    });
    recordAuditDiff({ before: result.before, after: result.after, meta: { operation } });
    if (result.event)
      await runtime.domainEventBus.publish(
        operation === "rollback" ? "agent.definition.rolled_back" : "agent.definition.published",
        result.event,
      );
    return dto(result.data.row, result.data.version, await visibleIds(actor));
  }
  return { list, choices, write, remove, history, detail, diff };
}
