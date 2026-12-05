import { type Database, schema } from "@workspace/db";
import { and, asc, eq, ilike, inArray, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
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

    async create(input: CreateDepartmentInput): Promise<DepartmentItemDto> {
      const created = await db.transaction(async (tx) => {
        const [parent] = await tx
          .select()
          .from(schema.sysDepartments)
          .where(eq(schema.sysDepartments.id, input.parentId))
          .limit(1);

        if (!parent) {
          throw DomainError.notFound("上级部门不存在");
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
      });

      return toDepartmentDto(created);
    },

    async update(input: UpdateDepartmentInput): Promise<DepartmentItemDto> {
      const [existing] = await db
        .select()
        .from(schema.sysDepartments)
        .where(eq(schema.sysDepartments.id, input.id))
        .limit(1);

      if (!existing) {
        throw DomainError.notFound("部门不存在");
      }

      if (existing.parentId === null && input.status === "disabled") {
        throw DomainError.conflict("根部门不允许停用");
      }

      const [updated] = await db
        .update(schema.sysDepartments)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.sysDepartments.id, input.id))
        .returning();

      if (!updated) {
        throw DomainError.notFound("部门不存在");
      }

      if (input.name !== undefined && input.name !== existing.name) {
        await authzService.invalidateByDeptSubtree(updated.path);
      }

      return toDepartmentDto(updated);
    },

    /**
     * Atomically moves a Department and its entire descendant subtree under `targetParentId`
     * using PostgreSQL `ltree` cycle prevention (`<@`) and single-statement `subpath` splicing,
     * then invalidates Redis Authorization Snapshots for all affected Users in the subtree.
     */
    async move(input: MoveDepartmentInput): Promise<DepartmentItemDto> {
      if (input.id === input.targetParentId) {
        throw DomainError.conflict("不能将部门移动到自身下");
      }

      const movedResult = await db.transaction(async (tx) => {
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

        if (dept.parentId === targetParent.id) {
          return { dept, changed: false };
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

        return { dept: refreshed, changed: true };
      });

      if (movedResult.changed) {
        await authzService.invalidateByDeptSubtree(movedResult.dept.path);
      }

      return toDepartmentDto(movedResult.dept);
    },

    async remove(id: number): Promise<{ deleted: true; id: number }> {
      const [dept] = await db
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

      const [child] = await db
        .select({ id: schema.sysDepartments.id })
        .from(schema.sysDepartments)
        .where(eq(schema.sysDepartments.parentId, id))
        .limit(1);

      if (child) {
        throw DomainError.conflict("该部门下仍存在子部门，请先移除或迁移子部门");
      }

      const [assignedUser] = await db
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(eq(schema.user.deptId, id))
        .limit(1);

      if (assignedUser) {
        throw DomainError.conflict("该部门下仍存在关联用户，请先调整用户所属部门");
      }

      await db.delete(schema.sysDepartments).where(eq(schema.sysDepartments.id, id));
      return { deleted: true, id };
    },
  };
}

export type DepartmentService = ReturnType<typeof createDepartmentService>;
