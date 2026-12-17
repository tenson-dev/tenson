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
import { requireAuthzContext } from "../../../middlewares/auth";
import { assertPermissionsWithinActorScope } from "../../authz/governance";
import { agentId, chatPolicy } from "../route";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine(
    (value) => value !== departmentAuditSkill,
    validationMessage("validation.reservedSkillSlug"),
  );
const params = z.object({ slug });
const definition = z.strictObject({
  name: z.string().trim().min(1).max(128),
  description: z.string().trim().min(1).max(1024),
  contentMd: z.string().trim().min(1).max(32_768),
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

export function createSkillRoute(runtime: ApiRuntime, options: { skills?: SkillMode }) {
  const router = createOpenAPIApp();
  const { db } = runtime;
  const manage = { permission: PERMISSIONS.SYSTEM_AGENT_MANAGE_SKILLS, blockImpersonation: true };
  const write = runtime.protect({
    ...manage,
    audit: { action: manage.permission, omitRequestBody: true },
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
  router.openapi({ ...list, middleware: runtime.protect(manage) }, async (c) => {
    const rows = await db
      .select()
      .from(table)
      .where(skillPermissionFilter(requireAuthzContext(c).permissions))
      .orderBy(table.slug);
    return c.json(rows.map(dto), 200);
  });
  router.openapi({ ...create, middleware: write }, async (c) => {
    const body = c.req.valid("json");
    assertPermissionsWithinActorScope(requireAuthzContext(c), body.requiredPermissions);
    const [row] = await db.insert(table).values(body).onConflictDoNothing().returning();
    if (!row) throw DomainError.conflict("errors.conflict");
    return c.json(dto(row), 201);
  });
  router.openapi({ ...update, middleware: write }, async (c) => {
    const actor = requireAuthzContext(c);
    const body = c.req.valid("json");
    assertPermissionsWithinActorScope(actor, body.requiredPermissions);
    const [row] = await db
      .update(table)
      .set({ ...body, updatedAt: new Date() })
      .where(
        and(eq(table.slug, c.req.valid("param").slug), skillPermissionFilter(actor.permissions)),
      )
      .returning();
    if (!row) throw DomainError.notFound("errors.notFound");
    return c.json(dto(row), 200);
  });
  router.openapi({ ...remove, middleware: write }, async (c) => {
    const [row] = await db
      .delete(table)
      .where(
        and(
          eq(table.slug, c.req.valid("param").slug),
          skillPermissionFilter(requireAuthzContext(c).permissions),
        ),
      )
      .returning({ id: table.id });
    if (!row) throw DomainError.notFound("errors.notFound");
    return c.json({ deleted: true as const }, 200);
  });
  return router;
}
