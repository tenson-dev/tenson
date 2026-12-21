import { createRoute, z } from "@hono/zod-openapi";
import {
  createSkillSource,
  departmentAuditPermissions,
  readDepartmentAuditSkill,
  readScheduleSkill,
  scheduleSkill,
  departmentAuditSkill,
  skillPermissionFilter,
} from "@tenson/agent/server";
import { schema } from "@tenson/db";
import {
  hasPermissions,
  ALL_PERMISSION_CODES,
  PERMISSIONS,
  validationMessage,
} from "@tenson/shared";
import { and, arrayContains, eq, getTableColumns, isNull } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/openapi";
import type { ApiRuntime } from "../../../lib/runtime";
import { recordAuditDiff } from "../../../middlewares/audit";
import { requireAuthzContext } from "../../../middlewares/auth";
import { permissionCatalogItemSchema } from "../../roles/schema";
import { createRoleService } from "../../roles/service";
import { resolveAgent, agentSlug, agentIds } from "../definitions/access";
import { chatPolicy } from "../route";
import { readConfig } from "../sandbox/config";
import { bundleDigest, parseSkillBundle, maxSkillRequestBytes } from "./bundle";
import { exportSkill } from "./export";
import { listSkillFiles, readSkillFiles } from "./files";
import { install, replace, auditSnapshot } from "./service";
import { fetchSkillBundle, type SkillSourceOptions } from "./source";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const readSlug = z
  .string()
  .min(1, validationMessage("validation.skillSlugRequired"))
  .max(64, validationMessage("validation.skillSlugMax"))
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, validationMessage("validation.skillSlugFormat"));
const readParams = z.object({ slug: readSlug });
const slug = readSlug.refine(
  (value) => value !== departmentAuditSkill && value !== scheduleSkill,
  validationMessage("validation.reservedSkillSlug"),
);
const params = z.object({ slug });
const definition = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.skillNameRequired"))
    .max(128, validationMessage("validation.skillNameMax")),
  description: z
    .string()
    .trim()
    .min(1, validationMessage("validation.skillDescriptionRequired"))
    .max(1024, validationMessage("validation.skillDescriptionMax")),
  contentMd: z
    .string()
    .trim()
    .min(1, validationMessage("validation.skillContentRequired"))
    .max(32_768, validationMessage("validation.skillContentMax")),
  requiredPermissions: z.array(z.enum(ALL_PERMISSION_CODES)).max(ALL_PERMISSION_CODES.length),
  agentIds,
  status: z.enum(["active", "disabled"]),
});
const document = definition.extend({ slug });
const skill = document
  .omit({ contentMd: true })
  .extend({
    id: z.int().positive().nullable(),
    slug: z.string(),
    isBuiltin: z.boolean(),
    version: z.string().nullable(),
    license: z.string().nullable(),
    compatibility: z.string().nullable(),
    sourceKind: z.enum([...schema.skillSourceKinds, "builtin"]),
    sourceRef: z.string().nullable(),
    bundleSha256: z.string(),
    hasScripts: z.boolean(),
    fileCount: z.int(),
    createdAt: z.iso.datetime().nullable(),
    updatedAt: z.iso.datetime().nullable(),
  })
  .openapi("AgentSkill");
const inlineResponse = skill.extend({ contentMd: definition.shape.contentMd });
const options = createRoute({
  method: "get",
  path: "/api/agents/skills/options",
  tags,
  summary: "List binding and Permission choices for Skill editors",
  responses: {
    200: jsonResponse(
      "Skill options",
      z
        .object({
          agents: z.array(z.object({ slug: agentSlug, name: z.string() })),
          permissions: z.array(permissionCatalogItemSchema),
        })
        .openapi("AgentSkillOptions"),
    ),
    ...errors,
  },
});
const importFile = createRoute({
  method: "post",
  path: "/api/agents/skills/import-file",
  tags,
  summary: "Install a local Agent Skill bundle",
  request: {
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: z.strictObject({
            file: z
              .instanceof(File, { error: validationMessage("validation.skillFile") })
              .openapi({ type: "string", format: "binary" }),
            overwrite: z.literal("true").optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: jsonResponse("Replaced skill", skill),
    201: jsonResponse("Installed skill", skill),
    ...errorResponses(413),
    ...errors,
  },
});
const importSource = createRoute({
  method: "post",
  path: "/api/agents/skills/import-source",
  tags,
  summary: "Install an Agent Skill from a public source",
  request: {
    body: requiredJsonBody(
      z.strictObject({
        source: z
          .string()
          .trim()
          .min(1, validationMessage("validation.skillSource"))
          .max(2048, validationMessage("validation.skillSource")),
        overwrite: z.boolean().optional(),
      }),
    ),
  },
  responses: {
    200: jsonResponse("Replaced skill", skill),
    201: jsonResponse("Installed skill", skill),
    ...errors,
  },
});
const sync = createRoute({
  method: "post",
  path: "/api/agents/skills/{slug}/sync",
  tags,
  summary: "Sync an Agent Skill from its stored source",
  request: { params },
  responses: { 200: jsonResponse("Synced skill", skill), ...errors },
});
const catalog = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/skills",
  tags,
  summary: "List procedures available to this User and assistant",
  request: { params: z.object({ agentId: agentSlug }) },
  responses: {
    200: jsonResponse(
      "Available procedures",
      z.array(z.object({ name: z.string(), description: z.string() })),
    ),
    ...errors,
  },
});
const list = createRoute({
  method: "get",
  path: "/api/agents/skills",
  tags,
  summary: "List visible built-in and installed Agent Skills",
  responses: { 200: jsonResponse("Procedures", z.array(skill)), ...errors },
});
const skillRuntime = createRoute({
  method: "get",
  path: "/api/agents/skills/runtime",
  tags,
  summary: "Read platform sandbox status for Agent Skills",
  responses: {
    200: jsonResponse("Skill runtime", z.object({ sandboxEnabled: z.boolean() })),
    ...errors,
  },
});
const fileInfo = z.object({
  path: z.string(),
  kind: z.enum(schema.agentSkillFiles.kind.enumValues),
  sizeBytes: z.int().nonnegative(),
  isText: z.boolean(),
});
const listFiles = createRoute({
  method: "get",
  path: "/api/agents/skills/{slug}/files",
  tags,
  summary: "List Agent Skill files",
  request: { params: readParams },
  responses: {
    200: jsonResponse(
      "Skill files",
      z.object({ files: z.array(fileInfo.extend({ sha256: z.string() })) }),
    ),
    ...errors,
  },
});
const fileContent = createRoute({
  method: "get",
  path: "/api/agents/skills/{slug}/files/content",
  tags,
  summary: "Preview an Agent Skill file",
  request: { params: readParams, query: z.object({ path: z.string().min(1) }) },
  responses: {
    200: jsonResponse("Skill file preview", fileInfo.extend({ content: z.string().nullable() })),
    ...errors,
  },
});
const download = createRoute({
  method: "get",
  path: "/api/agents/skills/{slug}/export",
  tags,
  summary: "Export a complete Agent Skill bundle",
  request: { params: readParams },
  responses: {
    200: {
      description: "Skill archive",
      content: { "application/zip": { schema: z.string().openapi({ format: "binary" }) } },
    },
    ...errors,
  },
});
const create = createRoute({
  method: "post",
  path: "/api/agents/skills",
  tags,
  summary: "Create a procedure",
  request: { body: requiredJsonBody(document) },
  responses: { 201: jsonResponse("Created procedure", inlineResponse), ...errors },
});
const update = createRoute({
  method: "put",
  path: "/api/agents/skills/{slug}",
  tags,
  summary: "Replace a procedure",
  request: { params, body: requiredJsonBody(definition) },
  responses: { 200: jsonResponse("Updated procedure", inlineResponse), ...errors },
});
const patch = createRoute({
  method: "patch",
  path: "/api/agents/skills/{slug}",
  tags,
  summary: "Update Agent Skill governance",
  request: {
    params,
    body: requiredJsonBody(
      definition
        .pick({ status: true, agentIds: true, requiredPermissions: true })
        .partial()
        .refine(
          (value) => Object.keys(value).length > 0,
          validationMessage("validation.skillPatchEmpty"),
        ),
    ),
  },
  responses: { 200: jsonResponse("Updated skill", skill), ...errors },
});
const remove = createRoute({
  method: "delete",
  path: "/api/agents/skills/{slug}",
  tags,
  summary: "Delete a procedure",
  request: { params },
  responses: { 200: jsonResponse("Deleted", z.object({ deleted: z.literal(true) })), ...errors },
});
export const skillRouteContracts = [
  catalog,
  list,
  skillRuntime,
  listFiles,
  fileContent,
  download,
  options,
  create,
  importFile,
  importSource,
  sync,
  update,
  patch,
  remove,
];
const table = schema.agentSkills;
const { contentMd: _content, ...columns } = getTableColumns(table);
function dto({
  contentMd: _body,
  ...row
}: Omit<typeof table.$inferSelect, "contentMd"> & { contentMd?: string }) {
  return skill.parse({
    ...row,
    isBuiltin: false,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

function inlineBundle({ name, description, contentMd, slug }: z.output<typeof document>) {
  const raw = `---\nname: ${slug}\ndescription: |-\n  ${description.replaceAll(/\r?\n/g, "\n  ")}\n---\n\n${contentMd}\n`;
  return {
    ...parseSkillBundle("SKILL.md", Buffer.from(raw)),
    name,
    description,
    contentMd,
    sourceKind: "inline" as const,
    sourceRef: null,
  };
}

export function createSkillRoute(runtime: ApiRuntime, sourceOptions: SkillSourceOptions = {}) {
  const router = createOpenAPIApp();
  const { db } = runtime;
  const listPolicy = runtime.protect({
    permission: PERMISSIONS.AGENT_SKILL_LIST,
    blockImpersonation: true,
  });
  const createPolicy = {
    permission: PERMISSIONS.AGENT_SKILL_CREATE,
    blockImpersonation: true,
    audit: { action: PERMISSIONS.AGENT_SKILL_CREATE, omitRequestBody: true },
  } as const;
  const updatePolicy = runtime.protect({
    permission: PERMISSIONS.AGENT_SKILL_UPDATE,
    blockImpersonation: true,
    audit: { action: PERMISSIONS.AGENT_SKILL_UPDATE, omitRequestBody: true },
  });
  const deletePolicy = runtime.protect({
    permission: PERMISSIONS.AGENT_SKILL_DELETE,
    blockImpersonation: true,
    audit: { action: PERMISSIONS.AGENT_SKILL_DELETE, omitRequestBody: true },
  });
  router.openapi({ ...catalog, middleware: runtime.protect(chatPolicy) }, async (c) => {
    const actor = requireAuthzContext(c);
    const agent = await resolveAgent(db, actor, c.req.valid("param").agentId);
    const source = createSkillSource(
      db,
      agent.slug,
      actor.permissions,
      agent.departmentAuditSkill,
      false,
      agent.tools.includes("createMyAutomation"),
    );
    return c.json(
      (await source.list()).map(({ name, description }) => ({ name, description })),
      200,
    );
  });
  router.openapi({ ...list, middleware: listPolicy }, async (c) => {
    const actor = requireAuthzContext(c);
    const rows = await db
      .select(columns)
      .from(table)
      .where(skillPermissionFilter(actor.permissions))
      .orderBy(table.slug);
    const items = rows.map(dto);
    for (const builtin of [departmentAuditSkill, scheduleSkill]) {
      const schedule = builtin === scheduleSkill;
      const requiredPermissions = schedule
        ? [PERMISSIONS.AGENT_AUTOMATION_CREATE]
        : departmentAuditPermissions;
      if (!requiredPermissions.every((code) => actor.permissions.includes(code))) continue;
      const agents = schema.agentDefinitions;
      const [{ file, metadata }, bindings] = await Promise.all([
        schedule ? readScheduleSkill() : readDepartmentAuditSkill(),
        db
          .select({ slug: agents.slug })
          .from(agents)
          .where(
            and(
              isNull(agents.deletedAt),
              schedule
                ? arrayContains(agents.tools, ["createMyAutomation"])
                : eq(agents.departmentAuditSkill, true),
            ),
          )
          .orderBy(agents.slug),
      ]);
      items.unshift(
        skill.parse({
          id: null,
          isBuiltin: true,
          slug: builtin,
          name: metadata.name,
          description: metadata.description,
          requiredPermissions,
          agentIds: bindings.map((item) => item.slug),
          status: "active",
          version: metadata.metadata?.version ?? null,
          license: metadata.license ?? null,
          compatibility: metadata.compatibility ?? null,
          sourceKind: "builtin",
          sourceRef: null,
          bundleSha256: bundleDigest([file]),
          fileCount: 1,
          hasScripts: false,
          createdAt: null,
          updatedAt: null,
        }),
      );
    }
    return c.json(items, 200);
  });
  router.openapi({ ...skillRuntime, middleware: listPolicy }, async (c) =>
    c.json({ sandboxEnabled: (await readConfig(db)).mode !== "disabled" }, 200),
  );
  router.openapi({ ...listFiles, middleware: listPolicy }, async (c) => {
    const files = await listSkillFiles(
      db,
      requireAuthzContext(c).permissions,
      c.req.valid("param").slug,
    );
    return c.json({ files }, 200);
  });
  router.openapi({ ...fileContent, middleware: listPolicy }, async (c) => {
    const [file] = await readSkillFiles(
      db,
      requireAuthzContext(c).permissions,
      c.req.valid("param").slug,
      c.req.valid("query").path,
    );
    const { path, kind, isText, sizeBytes, content } = file!;
    return c.json(
      { path, kind, isText, sizeBytes, content: isText ? content.toString("utf8") : null },
      200,
    );
  });
  router.openapi({ ...download, middleware: listPolicy }, async (c) => {
    const { slug } = c.req.valid("param");
    return exportSkill(slug, await readSkillFiles(db, requireAuthzContext(c).permissions, slug));
  });
  // Editors need binding choices without access to prompts or Role management.
  router.openapi(
    {
      ...options,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_SKILL_UPDATE,
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const definitions = schema.agentDefinitions;
      const [agents, permissions] = await Promise.all([
        db
          .select({ slug: definitions.slug, name: definitions.name })
          .from(definitions)
          .where(isNull(definitions.deletedAt))
          .orderBy(definitions.name),
        createRoleService(db, runtime.authzService).listPermissions(),
      ]);
      return c.json({ agents, permissions }, 200);
    },
  );
  router.openapi(
    {
      ...importFile,
      middleware: runtime.protect({
        ...createPolicy,
        idempotencyMaxRequestBytes: maxSkillRequestBytes,
      }),
    },
    async (c) => {
      const { file, overwrite } = c.req.valid("form");
      const actor = requireAuthzContext(c);
      if (
        overwrite &&
        !hasPermissions(actor.permissions, actor.isSuperAdmin, PERMISSIONS.AGENT_SKILL_UPDATE)
      )
        throw DomainError.forbidden("errors.forbidden");
      const bundle = {
        ...parseSkillBundle(file.name, await file.bytes()),
        sourceKind: "upload" as const,
        sourceRef: null,
      };
      if (overwrite) return c.json(dto(await replace(db, actor, bundle.slug, {}, bundle)), 200);
      const row = await install(db, actor, bundle, {
        agentIds: [],
        status: "disabled",
        requiredPermissions: [],
      });
      return c.json(dto(row), 201);
    },
  );
  router.openapi({ ...importSource, middleware: runtime.protect(createPolicy) }, async (c) => {
    const { source, overwrite } = c.req.valid("json");
    const actor = requireAuthzContext(c);
    if (
      overwrite &&
      !hasPermissions(actor.permissions, actor.isSuperAdmin, PERMISSIONS.AGENT_SKILL_UPDATE)
    )
      throw DomainError.forbidden("errors.forbidden");
    const bundle = await fetchSkillBundle(source, c.req.raw.signal, sourceOptions);
    if (overwrite) return c.json(dto(await replace(db, actor, bundle.slug, {}, bundle)), 200);
    return c.json(
      dto(
        await install(db, actor, bundle, {
          agentIds: [],
          status: "disabled",
          requiredPermissions: [],
        }),
      ),
      201,
    );
  });
  router.openapi({ ...sync, middleware: updatePolicy }, async (c) => {
    const { slug } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const [current] = await db
      .select({ id: table.id, sourceRef: table.sourceRef, bundleSha256: table.bundleSha256 })
      .from(table)
      .where(and(eq(table.slug, slug), skillPermissionFilter(actor.permissions)));
    if (!current) throw DomainError.notFound("errors.notFound");
    if (!current.sourceRef) throw DomainError.badRequest("errors.skillNoSource");
    const bundle = await fetchSkillBundle(current.sourceRef, c.req.raw.signal, sourceOptions);
    if (bundle.slug !== slug) throw DomainError.badRequest("errors.skillSourceMismatch");
    return c.json(dto(await replace(db, actor, slug, {}, bundle, current)), 200);
  });
  router.openapi({ ...create, middleware: runtime.protect(createPolicy) }, async (c) => {
    const body = c.req.valid("json");
    const { agentIds, status, requiredPermissions } = body;
    const row = await install(db, requireAuthzContext(c), inlineBundle(body), {
      agentIds,
      status,
      requiredPermissions,
    });
    return c.json({ ...dto(row), contentMd: row.contentMd }, 201);
  });
  router.openapi({ ...update, middleware: updatePolicy }, async (c) => {
    const body = c.req.valid("json");
    const { agentIds, status, requiredPermissions } = body;
    const bundle = inlineBundle({ ...body, slug: c.req.valid("param").slug });
    const row = await replace(
      db,
      requireAuthzContext(c),
      bundle.slug,
      { agentIds, status, requiredPermissions },
      bundle,
    );
    return c.json({ ...dto(row), contentMd: row.contentMd }, 200);
  });
  router.openapi({ ...patch, middleware: updatePolicy }, async (c) => {
    const row = await replace(
      db,
      requireAuthzContext(c),
      c.req.valid("param").slug,
      c.req.valid("json"),
    );
    return c.json(dto(row), 200);
  });
  router.openapi({ ...remove, middleware: deletePolicy }, async (c) => {
    const [row] = await db
      .delete(table)
      .where(
        and(
          eq(table.slug, c.req.valid("param").slug),
          skillPermissionFilter(requireAuthzContext(c).permissions),
        ),
      )
      .returning();
    if (!row) throw DomainError.notFound("errors.notFound");
    recordAuditDiff({ before: auditSnapshot(row), after: null });
    return c.json({ deleted: true as const }, 200);
  });
  return router;
}
