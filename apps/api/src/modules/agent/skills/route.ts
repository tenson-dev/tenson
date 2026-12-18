import { createRoute, z } from "@hono/zod-openapi";
import {
  createSkillSource,
  departmentAuditSkill,
  skillPermissionFilter,
  type SkillMode,
} from "@workspace/agent/server";
import { schema } from "@workspace/db";
import { ALL_PERMISSION_CODES, PERMISSIONS, validationMessage } from "@workspace/shared";
import { and, eq } from "drizzle-orm";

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
import { assertPermissionsWithinActorScope } from "../../authz/governance";
import { agentId, chatPolicy } from "../route";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const slug = z
  .string()
  .min(1, validationMessage("validation.skillSlugRequired"))
  .max(64, validationMessage("validation.skillSlugMax"))
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, validationMessage("validation.skillSlugFormat"))
  .refine(
    (value) => value !== departmentAuditSkill,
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
  agentIds: z.array(z.literal(agentId)).length(1),
  status: z.enum(["active", "disabled"]),
});
const document = definition.extend({ slug });
const skill = document
  .extend({ id: z.int().positive(), updatedAt: z.iso.datetime() })
  .openapi("AgentSkill");
const catalog = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/skills",
  tags,
  summary: "List procedures available to this User and assistant",
  request: { params: z.object({ agentId: z.literal(agentId) }) },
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
  summary: "List editable procedures, including disabled ones",
  responses: { 200: jsonResponse("Procedures", z.array(skill)), ...errors },
});
const create = createRoute({
  method: "post",
  path: "/api/agents/skills",
  tags,
  summary: "Create a procedure",
  request: { body: requiredJsonBody(document) },
  responses: { 201: jsonResponse("Created procedure", skill), ...errors },
});
const update = createRoute({
  method: "put",
  path: "/api/agents/skills/{slug}",
  tags,
  summary: "Replace a procedure",
  request: { params, body: requiredJsonBody(definition) },
  responses: { 200: jsonResponse("Updated procedure", skill), ...errors },
});
const remove = createRoute({
  method: "delete",
  path: "/api/agents/skills/{slug}",
  tags,
  summary: "Delete a procedure",
  request: { params },
  responses: { 200: jsonResponse("Deleted", z.object({ deleted: z.literal(true) })), ...errors },
});
export const skillRouteContracts = [catalog, list, create, update, remove];
const table = schema.agentSkills;
function dto(row: typeof table.$inferSelect) {
  return skill.parse({ ...row, updatedAt: row.updatedAt.toISOString() });
}
function toSkillAuditSnapshot(row: typeof table.$inferSelect) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    contentLength: row.contentMd.length,
    requiredPermissions: [...row.requiredPermissions],
    agentIds: [...row.agentIds],
    status: row.status,
  };
}

export function createSkillRoute(runtime: ApiRuntime, options: { skills?: SkillMode }) {
  const router = createOpenAPIApp();
  const { db } = runtime;
  const listPolicy = runtime.protect({
    permission: PERMISSIONS.AGENT_SKILL_LIST,
    blockImpersonation: true,
  });
  const createPolicy = runtime.protect({
    permission: PERMISSIONS.AGENT_SKILL_CREATE,
    blockImpersonation: true,
    audit: { action: PERMISSIONS.AGENT_SKILL_CREATE, omitRequestBody: true },
  });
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
    const source = createSkillSource(
      db,
      agentId,
      requireAuthzContext(c).permissions,
      options.skills,
    );
    return c.json(await source.list(), 200);
  });
  router.openapi({ ...list, middleware: listPolicy }, async (c) => {
    const rows = await db
      .select()
      .from(table)
      .where(skillPermissionFilter(requireAuthzContext(c).permissions))
      .orderBy(table.slug);
    return c.json(rows.map(dto), 200);
  });
  router.openapi({ ...create, middleware: createPolicy }, async (c) => {
    const body = c.req.valid("json");
    const requiredPermissions = [...new Set(body.requiredPermissions)];
    assertPermissionsWithinActorScope(requireAuthzContext(c), requiredPermissions);
    const [row] = await db
      .insert(table)
      .values({ ...body, requiredPermissions })
      .onConflictDoNothing()
      .returning();
    if (!row) throw DomainError.conflict("errors.conflict");
    recordAuditDiff({ before: null, after: toSkillAuditSnapshot(row) });
    return c.json(dto(row), 201);
  });
  router.openapi({ ...update, middleware: updatePolicy }, async (c) => {
    const actor = requireAuthzContext(c);
    const body = c.req.valid("json");
    const targetSlug = c.req.valid("param").slug;
    const requiredPermissions = [...new Set(body.requiredPermissions)];
    assertPermissionsWithinActorScope(actor, requiredPermissions);
    const [existing] = await db
      .select()
      .from(table)
      .where(and(eq(table.slug, targetSlug), skillPermissionFilter(actor.permissions)))
      .limit(1);
    if (!existing) throw DomainError.notFound("errors.notFound");
    const [row] = await db
      .update(table)
      .set({ ...body, requiredPermissions, updatedAt: new Date() })
      .where(and(eq(table.id, existing.id), skillPermissionFilter(actor.permissions)))
      .returning();
    if (!row) throw DomainError.notFound("errors.notFound");
    recordAuditDiff({
      before: toSkillAuditSnapshot(existing),
      after: toSkillAuditSnapshot(row),
    });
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
    recordAuditDiff({ before: toSkillAuditSnapshot(row), after: null });
    return c.json({ deleted: true as const }, 200);
  });
  return router;
}
