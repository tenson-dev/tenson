import { type Database, isDeptInDataScope, isSubtreeInDataScope, schema } from "@workspace/db";
import type { AuthzSnapshot } from "@workspace/shared";
import { and, asc, eq, ilike, inArray, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import type { AuditDiffRecorder } from "../../middlewares/audit";
import type { AuthzService } from "../authz/service";
import type { DepartmentItemDto } from "./schema";

function toDepartmentDto(row: schema.DepartmentRow): DepartmentItemDto {
  return {
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    path: row.path,
    sortOrder: row.sortOrder,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface ListDepartmentsInput {
  keyword?: string;
  status?: "active" | "disabled";
}

export interface CreateDepartmentInput {
  parentId: number;
  name: string;
  sortOrder: number;
  status: "active" | "disabled";
}

export interface UpdateDepartmentInput {
  id: number;
  name?: string;
  sortOrder?: number;
  status?: "active" | "disabled";
}

export interface MoveDepartmentInput {
  id: number;
  targetParentId: number;
}

export function createDepartmentService(db: Database, authzService: AuthzService) {
  return {
    async list(input: ListDepartmentsInput = {}): Promise<DepartmentItemDto[]> {
      const conditions = [];
      if (input.keyword && input.keyword.trim().length > 0) {
        conditions.push(ilike(schema.sysDepartments.name, `%${input.keyword.trim()}%`));
      }
      if (input.status) {
        conditions.push(eq(schema.sysDepartments.status, input.status));
      }

      const rows = await db
        .select()
        .from(schema.sysDepartments)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(schema.sysDepartments.sortOrder), asc(schema.sysDepartments.id));

      return rows.map(toDepartmentDto);
    },

    async create(input: CreateDepartmentInput, actor: AuthzSnapshot): Promise<DepartmentItemDto> {
      const created = await authzService.withTransaction(
        async (tx) => {
          const [parent] = await tx
            .select()
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.id, input.parentId))
            .limit(1);

          if (!parent) {
            throw DomainError.notFound("上级部门不存在");
          }

          if (!isSubtreeInDataScope(actor, parent.path)) {
            throw DomainError.forbidden("目标上级部门超出您可管理的子树数据范围");
          }

          if (parent.status === "disabled") {
            throw DomainError.badRequest("停用部门下不允许新增子部门");
          }

          const [inserted] = await tx
            .insert(schema.sysDepartments)
            .values({
              parentId: parent.id,
              name: input.name,
              path: "0",
              sortOrder: input.sortOrder,
              status: input.status,
            })
            .returning();

          if (!inserted) {
            throw new Error("Failed to insert department");
          }

          const [updated] = await tx
            .update(schema.sysDepartments)
            .set({ path: `${parent.path}.${inserted.id}` })
            .where(eq(schema.sysDepartments.id, inserted.id))
            .returning();

          if (!updated) {
            throw new Error("Failed to set department ltree path");
          }

          return updated;
        },
        { lockDeptTree: true },
      );

      return toDepartmentDto(created);
    },

    async update(
      input: UpdateDepartmentInput,
      actor: AuthzSnapshot,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<DepartmentItemDto> {
      let beforeSnapshot: DepartmentItemDto | null = null;
      const updated = await authzService.withTransaction(
        async (tx, invalidate) => {
          const [existing] = await tx
            .select()
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.id, input.id))
            .limit(1);

          if (!existing) {
            throw DomainError.notFound("部门不存在");
          }

          const allowed = await isDeptInDataScope(tx, actor, existing.id);
          if (!allowed) {
            throw DomainError.forbidden("目标部门超出您的数据范围");
          }

          if (existing.parentId === null && input.status === "disabled") {
            throw DomainError.conflict("根部门不允许停用");
          }

          beforeSnapshot = toDepartmentDto(existing);

          const [saved] = await tx
            .update(schema.sysDepartments)
            .set({
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
              ...(input.status !== undefined ? { status: input.status } : {}),
              updatedAt: new Date(),
            })
            .where(eq(schema.sysDepartments.id, input.id))
            .returning();

          if (!saved) {
            throw DomainError.notFound("部门不存在");
          }

          if (input.name !== undefined && input.name !== existing.name) {
            invalidate.deptSubtree(saved.path);
          }

          return saved;
        },
        { lockDeptTree: true },
      );

      const dto = toDepartmentDto(updated);
      onAuditDiff?.({ before: beforeSnapshot, after: dto });
      return dto;
    },

    /**
     * Atomically moves a Department and its entire descendant subtree under `targetParentId`
     * serialized by `pg_advisory_xact_lock`, enforcing subtree Data Scope on both source and
     * destination, PostgreSQL `ltree` cycle prevention (`<@`), single-statement `subpath`
     * splicing, and post-commit Redis Authorization Snapshot invalidation for the moved subtree.
     */
    async move(
      input: MoveDepartmentInput,
      actor: AuthzSnapshot,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<DepartmentItemDto> {
      if (input.id === input.targetParentId) {
        throw DomainError.conflict("不能将部门移动到自身下");
      }

      let beforeSnapshot: DepartmentItemDto | null = null;

      const movedDept = await authzService.withTransaction(
        async (tx, invalidate) => {
          const lockIds = [input.id, input.targetParentId].sort((a, b) => a - b);
          const lockedRows = await tx
            .select()
            .from(schema.sysDepartments)
            .where(inArray(schema.sysDepartments.id, lockIds))
            .orderBy(asc(schema.sysDepartments.id))
            .for("update");

          const dept = lockedRows.find((row) => row.id === input.id);
          if (!dept) {
            throw DomainError.notFound("待移动部门不存在");
          }
          if (dept.parentId === null) {
            throw DomainError.conflict("根部门不能调整上级部门");
          }

          const targetParent = lockedRows.find((row) => row.id === input.targetParentId);
          if (!targetParent) {
            throw DomainError.notFound("目标上级部门不存在");
          }

          if (
            !isSubtreeInDataScope(actor, dept.path) ||
            !isSubtreeInDataScope(actor, targetParent.path)
          ) {
            throw DomainError.forbidden("源部门或目标上级部门超出您可管理的子树数据范围");
          }

          if (targetParent.status === "disabled") {
            throw DomainError.badRequest("不能将部门移动到已停用的部门下");
          }

          beforeSnapshot = toDepartmentDto(dept);

          if (dept.parentId === targetParent.id) {
            return dept;
          }

          // Cycle prevention: reject if targetParent is inside dept's subtree (targetParent.path <@ dept.path)
          const cycleCheck = await tx.execute<{ is_descendant: boolean }>(
            sql`SELECT (${targetParent.path}::ltree <@ ${dept.path}::ltree) AS is_descendant`,
          );
          if (cycleCheck.rows[0]?.is_descendant) {
            throw DomainError.conflict("不能将部门移动到自身或后代部门下");
          }

          // Single-statement atomic subtree path splice
          await tx.execute(
            sql`
              UPDATE sys_departments
              SET
                path = (${targetParent.path}::ltree || subpath(path, nlevel(${dept.path}::ltree) - 1)),
                parent_id = CASE WHEN id = ${dept.id} THEN ${targetParent.id} ELSE parent_id END,
                updated_at = now()
              WHERE path <@ ${dept.path}::ltree
            `,
          );

          const [refreshed] = await tx
            .select()
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.id, dept.id))
            .limit(1);

          if (!refreshed) {
            throw new Error("Moved department not found after update");
          }

          invalidate.deptSubtree(refreshed.path);
          return refreshed;
        },
        { lockDeptTree: true },
      );

      const dto = toDepartmentDto(movedDept);
      onAuditDiff?.({ before: beforeSnapshot, after: dto });
      return dto;
    },

    async remove(
      id: number,
      actor: AuthzSnapshot,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<{ deleted: true; id: number }> {
      let beforeSnapshot: DepartmentItemDto | null = null;

      await authzService.withTransaction(
        async (tx, invalidate) => {
          const [dept] = await tx
            .select()
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.id, id))
            .limit(1);

          if (!dept) {
            throw DomainError.notFound("部门不存在");
          }

          if (dept.parentId === null) {
            throw DomainError.conflict("根部门不可删除");
          }

          const allowed = await isDeptInDataScope(tx, actor, dept.id);
          if (!allowed) {
            throw DomainError.forbidden("目标部门超出您的数据范围");
          }

          const [child] = await tx
            .select({ id: schema.sysDepartments.id })
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.parentId, id))
            .limit(1);

          if (child) {
            throw DomainError.conflict("该部门下仍存在子部门，请先移除或迁移子部门");
          }

          const [assignedUser] = await tx
            .select({ id: schema.user.id })
            .from(schema.user)
            .where(eq(schema.user.deptId, id))
            .limit(1);

          if (assignedUser) {
            throw DomainError.conflict("该部门下仍存在关联用户，请先调整用户所属部门");
          }

          beforeSnapshot = toDepartmentDto(dept);

          // Capture Users holding CUSTOM Roles referencing this Department BEFORE ON DELETE CASCADE fires
          const customScopeUsers = await tx
            .select({ userId: schema.sysUserRoles.userId })
            .from(schema.sysRoleDepartments)
            .innerJoin(
              schema.sysUserRoles,
              eq(schema.sysRoleDepartments.roleId, schema.sysUserRoles.roleId),
            )
            .where(eq(schema.sysRoleDepartments.deptId, id));

          await tx.delete(schema.sysDepartments).where(eq(schema.sysDepartments.id, id));
          invalidate.users(customScopeUsers.map((row) => row.userId));
        },
        { lockDeptTree: true },
      );

      onAuditDiff?.({ before: beforeSnapshot, after: null });
      return { deleted: true, id };
    },
  };
}

export type DepartmentService = ReturnType<typeof createDepartmentService>;
