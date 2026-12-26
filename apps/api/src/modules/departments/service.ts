import {
  buildDepartmentScopeFilter,
  type Database,
  DEPT_TREE_ADVISORY_LOCK_KEY,
  isDeptInDataScope,
  isSubtreeInDataScope,
  schema,
  matchesKeyword,
} from "@tenson/db";
import { attachmentExamples } from "@tenson/db/examples";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError, extractPgConstraintName, extractPgErrorCode } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { findUserIdsBoundToDeptCustomRoles } from "../authz/bindings";
import type { AuthzService, DatabaseTransaction } from "../authz/service";
import type {
  departmentListQuerySchema,
  createDepartmentBodySchema,
  updateDepartmentBodySchema,
  departmentIdParamSchema,
  moveDepartmentBodySchema,
  DepartmentItemDto,
} from "./schema";

function toDepartmentDto(row: schema.DepartmentRow): DepartmentItemDto {
  return {
    id: row.id,
    parentId: row.parentId,
    isRoot: row.parentId === null,
    name: row.name,
    path: row.path,
    sortOrder: row.sortOrder,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type DepartmentIdParams = z.infer<typeof departmentIdParamSchema>;
export type ListDepartmentsInput = z.infer<typeof departmentListQuerySchema>;
export type CreateDepartmentInput = z.infer<typeof createDepartmentBodySchema>;
export type UpdateDepartmentInput = DepartmentIdParams & z.infer<typeof updateDepartmentBodySchema>;
export type MoveDepartmentInput = DepartmentIdParams & z.infer<typeof moveDepartmentBodySchema>;

function lockDepartmentTree(tx: DatabaseTransaction) {
  return tx.execute(sql`SELECT pg_advisory_xact_lock(${DEPT_TREE_ADVISORY_LOCK_KEY})`);
}

export function createDepartmentService(
  db: Database,
  authzService: AuthzService,
  options: { readonly enableDemoModules?: boolean } = {},
) {
  const enableDemoModules = Boolean(options.enableDemoModules);
  return {
    async list(input: ListDepartmentsInput, actor: AuthzSnapshot): Promise<DepartmentItemDto[]> {
      const rows = await db
        .select()
        .from(schema.sysDepartments)
        .where(
          and(
            buildDepartmentScopeFilter(actor, { allowOwnDeptForSelf: true }),
            matchesKeyword(input.keyword, schema.sysDepartments.name),
            input.status ? eq(schema.sysDepartments.status, input.status) : undefined,
          ),
        )
        .orderBy(asc(schema.sysDepartments.sortOrder), asc(schema.sysDepartments.id));

      // 只保留连续可见的父链。CUSTOM 和搜索结果都可能在树中间断开。
      const visible = new Set(rows.map((row) => row.id));
      return rows.map((row) => {
        const path = row.path.split(".");
        let start = path.length - 1;
        while (start > 0 && visible.has(Number(path[start - 1]))) start--;
        return {
          ...toDepartmentDto(row),
          parentId: row.parentId !== null && visible.has(row.parentId) ? row.parentId : null,
          path: path.slice(start).join("."),
        };
      });
    },

    async create(input: CreateDepartmentInput, actor: AuthzSnapshot): Promise<DepartmentItemDto> {
      const created = await db.transaction(async (tx) => {
        await lockDepartmentTree(tx);
        const [parent] = await tx
          .select()
          .from(schema.sysDepartments)
          .where(eq(schema.sysDepartments.id, input.parentId))
          .limit(1);

        if (!parent) {
          throw DomainError.notFound("errors.parentDepartmentNotFound");
        }

        if (!isSubtreeInDataScope(actor, parent.path)) {
          throw DomainError.forbidden("errors.parentOutsideDataScope");
        }

        if (parent.status === "disabled") {
          throw DomainError.badRequest("errors.disabledDepartmentChild");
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

      const dto = toDepartmentDto(created);
      recordAuditDiff({ before: null, after: dto });
      return dto;
    },

    async update(input: UpdateDepartmentInput, actor: AuthzSnapshot): Promise<DepartmentItemDto> {
      const { after } = await authzService.withTransaction(
        async (tx, invalidate) => {
          await lockDepartmentTree(tx);
          const [existing] = await tx
            .select()
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.id, input.id))
            .limit(1);

          if (!existing) {
            throw DomainError.notFound("errors.departmentNotFound");
          }

          const allowed = await isDeptInDataScope(tx, actor, existing.id);
          if (!allowed) {
            throw DomainError.forbidden("errors.departmentOutsideDataScope");
          }

          if (existing.parentId === null && input.status === "disabled") {
            throw DomainError.conflict("errors.disableRootDepartment");
          }

          const before = toDepartmentDto(existing);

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
            throw DomainError.notFound("errors.departmentNotFound");
          }

          if (input.name !== undefined && input.name !== existing.name) {
            await invalidate.deptSubtree(saved.path);
          }

          return { before, after: toDepartmentDto(saved) };
        },
        { audit: (diff) => diff },
      );
      return after;
    },

    /**
     * Atomically moves a Department and its entire descendant subtree under `targetParentId`
     * serialized by `pg_advisory_xact_lock`, enforcing subtree Data Scope on both source and
     * destination, PostgreSQL `ltree` cycle prevention (`<@`), single-statement `subpath`
     * splicing, and post-commit Redis Authorization Snapshot invalidation for the moved subtree.
     */
    async move(input: MoveDepartmentInput, actor: AuthzSnapshot): Promise<DepartmentItemDto> {
      if (input.id === input.targetParentId) {
        throw DomainError.conflict("errors.departmentMoveToSelf");
      }

      const { after } = await authzService.withTransaction(
        async (tx, invalidate) => {
          await lockDepartmentTree(tx);
          const lockIds = [input.id, input.targetParentId].sort((a, b) => a - b);
          const lockedRows = await tx
            .select()
            .from(schema.sysDepartments)
            .where(inArray(schema.sysDepartments.id, lockIds))
            .orderBy(asc(schema.sysDepartments.id))
            .for("update");

          const dept = lockedRows.find((row) => row.id === input.id);
          if (!dept) {
            throw DomainError.notFound("errors.movingDepartmentNotFound");
          }
          if (dept.parentId === null) {
            throw DomainError.conflict("errors.rootDepartmentMove");
          }

          const targetParent = lockedRows.find((row) => row.id === input.targetParentId);
          if (!targetParent) {
            throw DomainError.notFound("errors.targetDepartmentParentMissing");
          }

          if (
            !isSubtreeInDataScope(actor, dept.path) ||
            !isSubtreeInDataScope(actor, targetParent.path)
          ) {
            throw DomainError.forbidden("errors.departmentMoveOutsideScope");
          }

          if (targetParent.status === "disabled") {
            throw DomainError.badRequest("errors.departmentMoveToDisabled");
          }

          const before = toDepartmentDto(dept);

          if (dept.parentId === targetParent.id) {
            return { before, after: before };
          }

          // Cycle prevention: reject if targetParent is inside dept's subtree (targetParent.path <@ dept.path)
          const cycleCheck = await tx.execute<{ is_descendant: boolean }>(
            sql`SELECT (${targetParent.path}::ltree <@ ${dept.path}::ltree) AS is_descendant`,
          );
          if (cycleCheck.rows[0]?.is_descendant) {
            throw DomainError.conflict("errors.departmentMoveToSelfOrDescendant");
          }

          // Block transfer FK checks until the new paths commit so the snapshot covers existing members.
          await tx
            .select({ id: schema.sysDepartments.id })
            .from(schema.sysDepartments)
            .where(sql`${schema.sysDepartments.path} <@ ${dept.path}::ltree`)
            .orderBy(asc(schema.sysDepartments.id))
            .for("update");
          await invalidate.deptSubtree(dept.path);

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

          return { before, after: toDepartmentDto(refreshed) };
        },
        { audit: (diff) => diff },
      );
      return after;
    },

    async remove(id: number, actor: AuthzSnapshot): Promise<{ deleted: true; id: number }> {
      await authzService.withTransaction(
        async (tx, invalidate) => {
          await lockDepartmentTree(tx);
          // Lock the target Department row FOR UPDATE before pre-checking child tables so any
          // concurrent INSERT holding a FOR KEY SHARE FK lock (e.g. sys_files / sys_users /
          // attachment_examples) finishes before pre-checks run, preventing race-induced generic 23503 errors.
          const [dept] = await tx
            .select()
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.id, id))
            .for("update")
            .limit(1);

          if (!dept) {
            throw DomainError.notFound("errors.departmentNotFound");
          }

          if (dept.parentId === null) {
            throw DomainError.conflict("errors.deleteRootDepartment");
          }

          const allowed = await isDeptInDataScope(tx, actor, dept.id);
          if (!allowed) {
            throw DomainError.forbidden("errors.departmentOutsideDataScope");
          }

          const [child] = await tx
            .select({ id: schema.sysDepartments.id })
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.parentId, id))
            .limit(1);

          if (child) {
            throw DomainError.conflict("errors.departmentHasChildren");
          }

          const [assignedUser] = await tx
            .select({ id: schema.sysUsers.id, deletedAt: schema.sysUsers.deletedAt })
            .from(schema.sysUsers)
            .where(eq(schema.sysUsers.deptId, id))
            .orderBy(sql`${schema.sysUsers.deletedAt} NULLS FIRST`)
            .limit(1);

          if (assignedUser) {
            throw DomainError.conflict(
              assignedUser.deletedAt === null
                ? "errors.departmentHasUsers"
                : "errors.departmentHasArchivedUsers",
            );
          }

          const [attachedFile] = await tx
            .select({ id: schema.sysFiles.id })
            .from(schema.sysFiles)
            .where(eq(schema.sysFiles.deptId, id))
            .limit(1);

          if (attachedFile) {
            throw DomainError.conflict("errors.departmentHasFiles");
          }

          if (enableDemoModules) {
            const [exampleRecord] = await tx
              .select({ id: attachmentExamples.id })
              .from(attachmentExamples)
              .where(eq(attachmentExamples.deptId, id))
              .limit(1);

            if (exampleRecord) {
              throw DomainError.conflict("errors.departmentHasRecords");
            }
          }

          const [importJobRecord] = await tx
            .select({ id: schema.sysImportJobs.id })
            .from(schema.sysImportJobs)
            .where(eq(schema.sysImportJobs.deptId, id))
            .limit(1);

          if (importJobRecord) {
            throw DomainError.conflict("errors.departmentHasRecords");
          }

          const before = toDepartmentDto(dept);

          // Capture Users holding CUSTOM Roles referencing this Department BEFORE ON DELETE CASCADE fires
          const customScopeUserIds = await findUserIdsBoundToDeptCustomRoles(tx, id);

          try {
            await tx.delete(schema.sysDepartments).where(eq(schema.sysDepartments.id, id));
          } catch (error) {
            if (extractPgErrorCode(error) === "23503") {
              const constraint = extractPgConstraintName(error) ?? "";
              if (constraint.includes("sys_files")) {
                throw DomainError.conflict("errors.departmentHasFiles");
              }
              if (
                constraint.includes("example_attachment_records") ||
                constraint.includes("sys_import_jobs") ||
                constraint.startsWith("usage_events_") ||
                constraint.startsWith("usage_daily_rollups_")
              ) {
                throw DomainError.conflict("errors.departmentHasRecords");
              }
              if (constraint.includes("sys_departments_parent_id")) {
                throw DomainError.conflict("errors.departmentHasChildren");
              }
              if (constraint.includes("sys_users")) {
                throw DomainError.conflict("errors.departmentHasUsers");
              }
            }
            throw error;
          }
          invalidate.users(customScopeUserIds);
          return before;
        },
        { audit: (before) => ({ before, after: null }) },
      );

      return { deleted: true, id };
    },
  };
}

export type DepartmentService = ReturnType<typeof createDepartmentService>;
