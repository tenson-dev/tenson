import { type Database, schema, matchesKeyword } from "@tenson/db";
import { REDACTED_VALUE } from "@tenson/shared";
import { isSensitiveConfigKey, managedSettings } from "@tenson/shared/settings";
import { and, asc, desc, eq, getTableColumns, notInArray, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import { createConfigWriter, lockSettingsGroup, validateConfigValue } from "./mutations";
import type {
  listConfigsQuerySchema,
  createConfigBodySchema,
  updateConfigBodySchema,
  SystemConfigItemDto,
  SystemConfigValueDto,
} from "./schema";
import type { ConfigValues } from "./values";

function toConfigAuditSnapshot(row: schema.SystemConfigRow) {
  return {
    id: row.id,
    configKey: row.configKey,
    name: row.name,
    configValue: isSensitiveConfigKey(row.configKey) ? REDACTED_VALUE : row.configValue,
    isBuiltin: row.isBuiltin,
    remark: row.remark,
  };
}

function toConfigManagementFields(row: Pick<schema.SystemConfigRow, "configKey" | "configValue">) {
  const isSensitive = isSensitiveConfigKey(row.configKey);
  return {
    configValue: isSensitive ? REDACTED_VALUE : row.configValue,
    isSensitive,
    managedGroup: managedSettings.get(row.configKey)?.group ?? null,
  };
}

function toConfigItem(
  row: schema.SystemConfigRow,
  updatedByName: string | null,
  updatedByArchived: boolean,
): SystemConfigItemDto {
  return {
    id: row.id,
    configKey: row.configKey,
    name: row.name,
    ...toConfigManagementFields(row),
    isBuiltin: row.isBuiltin,
    remark: row.remark,
    updatedBy: row.updatedBy,
    updatedByName,
    updatedByArchived,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function lockConfig(tx: DatabaseTransaction, id: number) {
  // Match the group-before-row lock order of settings writes. Managed keys cannot be renamed,
  // and custom keys cannot become managed through a rename.
  const [target] = await tx
    .select({ key: schema.sysConfigs.configKey })
    .from(schema.sysConfigs)
    .where(eq(schema.sysConfigs.id, id));
  if (!target) throw DomainError.notFound("errors.configNotFound");
  const managed = managedSettings.get(target.key);
  if (managed) await lockSettingsGroup(tx, managed.group);

  const [locked] = await tx
    .select()
    .from(schema.sysConfigs)
    .where(eq(schema.sysConfigs.id, id))
    .for("update")
    .limit(1);

  if (!locked) {
    throw DomainError.notFound("errors.configNotFound");
  }
  return locked;
}

function recordConfigRequestFields(sensitive: boolean) {
  const fields = ["configKey", "name", "isBuiltin", "remark"];
  if (!sensitive) fields.push("configValue");
  recordAuditDiff({ redaction: { allowRequestFields: fields } });
}

export type ListConfigsInput = Omit<
  z.infer<typeof listConfigsQuerySchema>,
  "isBuiltin" | "includeManaged"
> & {
  isBuiltin?: boolean;
  includeManaged?: boolean;
};
export type CreateConfigInput = z.infer<typeof createConfigBodySchema>;
export type UpdateConfigInput = z.infer<typeof updateConfigBodySchema>;

export function createConfigService(db: Database, values: ConfigValues) {
  const write = createConfigWriter(values);

  async function hydrateConfig(row: schema.SystemConfigRow): Promise<SystemConfigItemDto> {
    let updatedByName: string | null = null;
    let updatedByArchived = false;
    if (row.updatedBy) {
      const [actor] = await db
        .select({
          name: schema.sysUsers.name,
          archived: sql<boolean>`${schema.sysUsers.deletedAt} IS NOT NULL`,
        })
        .from(schema.sysUsers)
        .where(eq(schema.sysUsers.id, row.updatedBy))
        .limit(1);
      updatedByName = actor?.name ?? null;
      updatedByArchived = Boolean(actor?.archived);
    }

    return toConfigItem(row, updatedByName, updatedByArchived);
  }

  return {
    async getByKey(rawKey: string): Promise<SystemConfigValueDto> {
      const row = await values.getByKey(rawKey);
      if (!row) throw DomainError.notFound("errors.configKeyNotFound", { key: rawKey.trim() });
      return { ...row, ...toConfigManagementFields(row) };
    },

    async list(input: ListConfigsInput) {
      const managedKeys =
        input.includeManaged === false
          ? managedSettings.groups.flatMap((group) => group.settings.map((setting) => setting.key))
          : [];
      const whereClause = and(
        matchesKeyword(input.keyword, schema.sysConfigs.name, schema.sysConfigs.configKey),
        input.isBuiltin !== undefined
          ? eq(schema.sysConfigs.isBuiltin, input.isBuiltin)
          : undefined,
        managedKeys.length > 0 ? notInArray(schema.sysConfigs.configKey, managedKeys) : undefined,
      );
      const order = input.sortOrder === "asc" ? asc : desc;

      const [total, rows] = await Promise.all([
        db.$count(schema.sysConfigs, whereClause),
        db
          .select({
            ...getTableColumns(schema.sysConfigs),
            updatedByName: schema.sysUsers.name,
            updatedByArchived: sql<boolean>`${schema.sysUsers.deletedAt} IS NOT NULL`,
          })
          .from(schema.sysConfigs)
          .leftJoin(schema.sysUsers, eq(schema.sysConfigs.updatedBy, schema.sysUsers.id))
          .where(whereClause)
          .orderBy(order(schema.sysConfigs[input.sortBy]), asc(schema.sysConfigs.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map((row) =>
          toConfigItem(row, row.updatedByName, Boolean(row.updatedByArchived)),
        ),
        total,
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
      const managed = managedSettings.get(normalizedKey);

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
          const locked = await lockConfig(tx, id);
          const nextKey = input.configKey?.trim();
          const keyChanged = nextKey !== undefined && nextKey !== locked.configKey;
          const managed = managedSettings.get(locked.configKey);
          const nextManaged = nextKey === undefined ? undefined : managedSettings.get(nextKey);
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
          const locked = await lockConfig(tx, id);
          if (locked.isBuiltin || managedSettings.get(locked.configKey)) {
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
