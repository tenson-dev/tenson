import { type Database, schema, toContainsLikePattern } from "@workspace/db";
import { REDACTED_VALUE } from "@workspace/shared";
import { isSensitiveConfigKey, systemSettings } from "@workspace/shared/settings";
import { and, asc, count, desc, eq, ilike, or } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import { createConfigWriter, lockSettingsGroup, validateConfigValue } from "./mutations";
import type { SystemConfigItemDto, SystemConfigValueDto } from "./schema";
import type { ConfigValues } from "./values";

function toConfigAuditSnapshot(row: {
  id: number;
  configKey: string;
  name: string;
  configValue: string;
  isBuiltin: boolean;
  remark: string | null;
}) {
  return {
    id: row.id,
    configKey: row.configKey,
    name: row.name,
    configValue: isSensitiveConfigKey(row.configKey) ? REDACTED_VALUE : row.configValue,
    isBuiltin: row.isBuiltin,
    remark: row.remark,
  };
}

function toConfigManagementFields(row: { configKey: string; configValue: string }) {
  const isSensitive = isSensitiveConfigKey(row.configKey);
  return {
    configValue: isSensitive ? REDACTED_VALUE : row.configValue,
    isSensitive,
    managedGroup: systemSettings.get(row.configKey)?.group ?? null,
  };
}

function recordConfigRequestFields(sensitive: boolean) {
  const fields = ["configKey", "name", "isBuiltin", "remark"];
  if (!sensitive) fields.push("configValue");
  recordAuditDiff({ redaction: { allowRequestFields: fields } });
}

export interface ListConfigsInput {
  page: number;
  pageSize: number;
  keyword?: string;
  isBuiltin?: boolean;
  sortBy: "id" | "configKey" | "name" | "updatedAt";
  sortOrder: "asc" | "desc";
}

export interface CreateConfigInput {
  configKey: string;
  name: string;
  configValue: string;
  isBuiltin: boolean;
  remark?: string | null;
}

export interface UpdateConfigInput {
  configKey?: string;
  name?: string;
  configValue?: string;
  isBuiltin?: boolean;
  remark?: string | null;
}

export function createConfigService(db: Database, values: ConfigValues) {
  const write = createConfigWriter(values);

  async function hydrateConfig(row: schema.SystemConfigRow): Promise<SystemConfigItemDto> {
    let updatedByName: string | null = null;
    if (row.updatedBy) {
      const [actor] = await db
        .select({ name: schema.sysUsers.name })
        .from(schema.sysUsers)
        .where(eq(schema.sysUsers.id, row.updatedBy))
        .limit(1);
      updatedByName = actor?.name ?? null;
    }

    return {
      id: row.id,
      configKey: row.configKey,
      name: row.name,
      ...toConfigManagementFields(row),
      isBuiltin: row.isBuiltin,
      remark: row.remark,
      updatedBy: row.updatedBy,
      updatedByName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  return {
    async getByKey(rawKey: string): Promise<SystemConfigValueDto> {
      const row = await values.getByKey(rawKey);
      if (!row) throw DomainError.notFound("errors.configKeyNotFound", { key: rawKey.trim() });
      return { ...row, ...toConfigManagementFields(row) };
    },

    async list(input: ListConfigsInput) {
      const conditions = [];
      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = toContainsLikePattern(input.keyword);
        conditions.push(
          or(ilike(schema.sysConfigs.name, pattern), ilike(schema.sysConfigs.configKey, pattern)),
        );
      }
      if (input.isBuiltin !== undefined) {
        conditions.push(eq(schema.sysConfigs.isBuiltin, input.isBuiltin));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const sortColumn =
        input.sortBy === "updatedAt"
          ? schema.sysConfigs.updatedAt
          : input.sortBy === "name"
            ? schema.sysConfigs.name
            : input.sortBy === "configKey"
              ? schema.sysConfigs.configKey
              : schema.sysConfigs.id;
      const orderExpr = input.sortOrder === "desc" ? desc(sortColumn) : asc(sortColumn);

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysConfigs).where(whereClause),
        db
          .select({
            id: schema.sysConfigs.id,
            configKey: schema.sysConfigs.configKey,
            name: schema.sysConfigs.name,
            configValue: schema.sysConfigs.configValue,
            isBuiltin: schema.sysConfigs.isBuiltin,
            remark: schema.sysConfigs.remark,
            updatedBy: schema.sysConfigs.updatedBy,
            updatedByName: schema.sysUsers.name,
            createdAt: schema.sysConfigs.createdAt,
            updatedAt: schema.sysConfigs.updatedAt,
          })
          .from(schema.sysConfigs)
          .leftJoin(schema.sysUsers, eq(schema.sysConfigs.updatedBy, schema.sysUsers.id))
          .where(whereClause)
          .orderBy(orderExpr, asc(schema.sysConfigs.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map((row) => ({
          id: row.id,
          configKey: row.configKey,
          name: row.name,
          ...toConfigManagementFields(row),
          isBuiltin: row.isBuiltin,
          remark: row.remark,
          updatedBy: row.updatedBy,
          updatedByName: row.updatedByName ?? null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
        total: Number(totalResult[0]?.total ?? 0),
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async create(
      input: CreateConfigInput,
      actorUserId: string | null,
    ): Promise<SystemConfigItemDto> {
      const normalizedKey = input.configKey.trim();
      recordConfigRequestFields(isSensitiveConfigKey(normalizedKey));
      const configValue = validateConfigValue(normalizedKey, input.configValue);
      const managed = systemSettings.get(normalizedKey);

      const insert = async (source: Database | DatabaseTransaction) => {
        const [row] = await source
          .insert(schema.sysConfigs)
          .values({
            configKey: normalizedKey,
            name: input.name.trim(),
            configValue,
            isBuiltin: managed !== undefined || input.isBuiltin,
            remark: input.remark?.trim() || null,
            updatedBy: actorUserId,
          })
          .onConflictDoNothing({ target: schema.sysConfigs.configKey })
          .returning();
        return {
          result: row,
          cacheKeys: row || managed ? [normalizedKey] : [],
          diff: row ? { before: null, after: toConfigAuditSnapshot(row) } : undefined,
          statusCode: 201,
        };
      };
      const created = await write(
        managed
          ? db.transaction(async (tx) => {
              await lockSettingsGroup(tx, managed.group);
              return insert(tx);
            })
          : insert(db),
      );
      if (!created) throw DomainError.conflict("errors.configKeyExists", { key: normalizedKey });
      return hydrateConfig(created);
    },

    async update(
      id: number,
      input: UpdateConfigInput,
      actorUserId: string | null,
    ): Promise<SystemConfigItemDto> {
      const saved = await write(
        db.transaction(async (tx) => {
          const [locked] = await tx
            .select()
            .from(schema.sysConfigs)
            .where(eq(schema.sysConfigs.id, id))
            .for("update")
            .limit(1);

          if (!locked) {
            throw DomainError.notFound("errors.configNotFound");
          }

          const nextKey = input.configKey?.trim();
          const keyChanged = nextKey !== undefined && nextKey !== locked.configKey;
          const managed = systemSettings.get(locked.configKey);
          const nextManaged = nextKey === undefined ? undefined : systemSettings.get(nextKey);
          const sensitive = isSensitiveConfigKey(locked.configKey);
          const nextSensitive = nextKey === undefined ? sensitive : isSensitiveConfigKey(nextKey);
          // Resolve both keys before allowing the request body into the Audit Log.
          recordConfigRequestFields(sensitive || nextSensitive);

          if (locked.isBuiltin || managed) {
            if (keyChanged) throw DomainError.conflict("errors.builtinConfigKeyLocked");
            if (input.isBuiltin === false) {
              throw DomainError.conflict("errors.builtinConfigFlagLocked");
            }
          }

          if (keyChanged) {
            if (nextManaged) throw DomainError.conflict("errors.configKeyExists", { key: nextKey });
            if (sensitive && !nextSensitive && input.configValue === undefined) {
              // Renaming must not turn an existing secret into a readable custom System Config.
              throw DomainError.conflict("errors.configSensitiveRenameRequiresValue");
            }
            const [duplicate] = await tx
              .select({ id: schema.sysConfigs.id })
              .from(schema.sysConfigs)
              .where(eq(schema.sysConfigs.configKey, nextKey))
              .limit(1);

            if (duplicate && duplicate.id !== locked.id) {
              throw DomainError.conflict("errors.configKeyExists", { key: nextKey });
            }
          }

          const configValue = validateConfigValue(
            nextKey ?? locked.configKey,
            input.configValue ?? locked.configValue,
          );

          const [saved] = await tx
            .update(schema.sysConfigs)
            .set({
              ...(nextKey !== undefined ? { configKey: nextKey } : {}),
              ...(input.name !== undefined ? { name: input.name.trim() } : {}),
              ...(input.configValue !== undefined ? { configValue } : {}),
              ...(managed || input.isBuiltin !== undefined
                ? { isBuiltin: !!managed || input.isBuiltin }
                : {}),
              ...(input.remark !== undefined ? { remark: input.remark?.trim() || null } : {}),
              updatedBy: actorUserId,
              updatedAt: new Date(),
            })
            .where(eq(schema.sysConfigs.id, locked.id))
            .returning();

          if (!saved) {
            throw DomainError.notFound("errors.configNotFound");
          }

          return {
            result: saved,
            cacheKeys: [locked.configKey, saved.configKey],
            diff: { before: toConfigAuditSnapshot(locked), after: toConfigAuditSnapshot(saved) },
          };
        }),
      );
      return hydrateConfig(saved);
    },

    async remove(id: number): Promise<{ deleted: true; id: number }> {
      return write(
        db.transaction(async (tx) => {
          const [locked] = await tx
            .select()
            .from(schema.sysConfigs)
            .where(eq(schema.sysConfigs.id, id))
            .for("update")
            .limit(1);

          if (!locked) {
            throw DomainError.notFound("errors.configNotFound");
          }

          if (locked.isBuiltin || systemSettings.get(locked.configKey)) {
            throw DomainError.conflict("errors.builtinConfigProtected");
          }

          await tx.delete(schema.sysConfigs).where(eq(schema.sysConfigs.id, locked.id));
          return {
            result: { deleted: true, id } as const,
            cacheKeys: [locked.configKey],
            diff: { before: toConfigAuditSnapshot(locked), after: null },
          };
        }),
      );
    },

    async refreshCache(): Promise<{ clearedKeys: number }> {
      const clearedKeys = await values.flush();
      recordAuditDiff({ meta: { clearedKeys } });
      return { clearedKeys };
    },
  };
}

export type ConfigService = ReturnType<typeof createConfigService>;
