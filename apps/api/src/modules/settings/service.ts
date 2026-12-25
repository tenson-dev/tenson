import { type Database, schema } from "@tenson/db";
import { REDACTED_VALUE, validationMessage } from "@tenson/shared";
import {
  isSensitiveConfigKey,
  knowledgeChunkOverlapSetting,
  knowledgeChunkSizeSetting,
  type SettingDefinition,
  type SettingGroup,
  type SettingsRegistry,
  type SettingValue,
  systemSettings,
} from "@tenson/shared/settings";
import { eq, inArray, sql } from "drizzle-orm";
import type { $ZodIssue } from "zod/v4/core";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { createConfigWriter, lockSettingsGroup } from "../configs/mutations";
import type { ConfigValues } from "../configs/values";
import type { SettingGroupDto, SettingItemDto } from "./schema";

type SettingRow = Pick<schema.SystemConfigRow, "configKey" | "configValue" | "updatedAt"> & {
  updatedByName: string | null;
  updatedByArchived: boolean;
};

const configs = schema.sysConfigs;

function toSettingItem(definition: SettingDefinition, row?: SettingRow): SettingItemDto {
  const { key, defaultValue } = definition;
  const sensitive = isSensitiveConfigKey(key);
  const parsed = row && definition.parseStored(row.configValue);
  return {
    key,
    source: parsed ? (parsed.success ? "config" : "invalid") : "default",
    value: sensitive ? null : parsed ? (parsed.success ? parsed.data : null) : defaultValue,
    defaultValue: sensitive ? null : defaultValue,
    sensitive,
    configured: row !== undefined,
    ...(row && parsed && !parsed.success && !sensitive ? { invalidRawValue: row.configValue } : {}),
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedByName: row?.updatedByName ?? null,
    updatedByArchived: Boolean(row?.updatedByArchived),
  };
}

export function toSettingAuditValue(definition: SettingDefinition, raw: string): SettingValue {
  if (isSensitiveConfigKey(definition.key)) return REDACTED_VALUE;
  const parsed = definition.parseStored(raw);
  return parsed.success ? parsed.data : raw;
}

export function createSettingsService(
  db: Database,
  values: ConfigValues,
  registry: SettingsRegistry = systemSettings,
) {
  function requireSettingsGroup(id: string): SettingGroup {
    const group = registry.getGroup(id);
    if (!group) throw DomainError.notFound("errors.settingsGroupNotFound");
    return group;
  }

  const write = createConfigWriter(values);

  async function queryRows(keys: readonly string[]) {
    const rows = await db
      .select({
        configKey: configs.configKey,
        configValue: configs.configValue,
        updatedAt: configs.updatedAt,
        updatedByName: schema.sysUsers.name,
        updatedByArchived: sql<boolean>`${schema.sysUsers.deletedAt} IS NOT NULL`,
      })
      .from(configs)
      .leftJoin(schema.sysUsers, eq(configs.updatedBy, schema.sysUsers.id))
      .where(inArray(configs.configKey, keys));
    return new Map(
      rows.map((row) => [
        row.configKey,
        { ...row, updatedByArchived: Boolean(row.updatedByArchived) },
      ]),
    );
  }

  function toGroup(group: SettingGroup, rows: ReadonlyMap<string, SettingRow>): SettingGroupDto {
    return {
      id: group.id,
      items: group.settings.map((definition) =>
        toSettingItem(definition, rows.get(definition.key)),
      ),
    };
  }

  async function readGroup(group: SettingGroup) {
    return toGroup(group, await queryRows(group.settings.map(({ key }) => key)));
  }

  return {
    async list() {
      const groups = registry.groups;
      const rows = await queryRows(groups.flatMap((group) => group.settings.map(({ key }) => key)));
      return { groups: groups.map((group) => toGroup(group, rows)) };
    },

    async update(id: string, patch: Record<string, unknown>, actorUserId: string) {
      const group = requireSettingsGroup(id);
      const issues: $ZodIssue[] = [];
      const entries: Array<{ definition: SettingDefinition; raw: string }> = [];
      const allowRequestFields: string[] = [];
      for (const [key, input] of Object.entries(patch)) {
        const definition = registry.get(key);
        if (definition?.group !== group.id) {
          issues.push({
            code: "custom",
            path: [key],
            message: validationMessage("validation.settingsWrongGroup"),
          });
          continue;
        }
        const result = definition.schema.safeParse(input);
        const sensitive = isSensitiveConfigKey(key);
        if (!result.success) {
          if (sensitive) {
            issues.push({
              code: "custom",
              path: [key],
              message: validationMessage("validation.settingsInvalidValue"),
            });
          } else {
            issues.push(
              ...result.error.issues.map((entry) => ({ ...entry, path: [key, ...entry.path] })),
            );
          }
          continue;
        }
        if (!sensitive) allowRequestFields.push(key);
        entries.push({ definition, raw: definition.serialize(result.data) });
      }
      recordAuditDiff({ redaction: { allowRequestFields }, meta: { group: group.id } });
      if (issues.length > 0) return { valid: false, issues } as const;

      const keys = entries.map(({ definition }) => definition.key);
      const readKeys = new Set(keys);
      if (group.id === "knowledge") {
        readKeys.add(knowledgeChunkSizeSetting.key);
        readKeys.add(knowledgeChunkOverlapSetting.key);
      }
      await write(
        db.transaction(async (tx) => {
          await lockSettingsGroup(tx, group.id);
          const previous = await tx
            .select({
              key: configs.configKey,
              raw: configs.configValue,
              isBuiltin: configs.isBuiltin,
            })
            .from(configs)
            .where(inArray(configs.configKey, [...readKeys]))
            .for("update");
          const byKey = new Map(previous.map((row) => [row.key, row]));
          if (group.id === "knowledge") {
            // Validate both values under the group lock so concurrent partial updates cannot conflict.
            function effective(
              setting: typeof knowledgeChunkSizeSetting | typeof knowledgeChunkOverlapSetting,
            ) {
              const submitted = entries.find(({ definition }) => definition.key === setting.key);
              const raw = submitted?.raw ?? byKey.get(setting.key)?.raw;
              return raw === undefined ? setting.defaultValue : setting.parseStored(raw).data;
            }
            const size = effective(knowledgeChunkSizeSetting);
            const overlap = effective(knowledgeChunkOverlapSetting);
            if (size === undefined || overlap === undefined || overlap > Math.floor(size / 2)) {
              issues.push({
                code: "custom",
                path: [knowledgeChunkOverlapSetting.key],
                message: validationMessage("validation.knowledgeWindow"),
              });
              return { result: undefined, cacheKeys: [] };
            }
          }
          const mutations = entries.filter(({ definition, raw }) => {
            const row = byKey.get(definition.key);
            return row?.raw !== raw || !row.isBuiltin;
          });

          if (mutations.length > 0) {
            await tx
              .insert(configs)
              .values(
                mutations.map(({ definition, raw }) => ({
                  configKey: definition.key,
                  configValue: raw,
                  name: definition.name,
                  isBuiltin: true,
                  updatedBy: actorUserId,
                })),
              )
              .onConflictDoUpdate({
                target: configs.configKey,
                set: {
                  configValue: sql`excluded.config_value`,
                  isBuiltin: true,
                  updatedBy: actorUserId,
                  updatedAt: new Date(),
                },
              });
          }
          const changed = mutations.map(({ definition, raw }) => {
            const prior = byKey.get(definition.key);
            return {
              key: definition.key,
              before: prior ? toSettingAuditValue(definition, prior.raw) : null,
              after: toSettingAuditValue(definition, raw),
            };
          });
          return {
            result: undefined,
            cacheKeys: keys,
            diff: {
              before: Object.fromEntries(changed.map(({ key, before }) => [key, before])),
              after: Object.fromEntries(changed.map(({ key, after }) => [key, after])),
            },
          };
        }),
      );
      if (issues.length > 0) return { valid: false, issues } as const;
      return { valid: true, group: await readGroup(group) } as const;
    },

    async reset(id: string, keys?: readonly string[]) {
      const group = requireSettingsGroup(id);
      const definitions = new Map(group.settings.map((definition) => [definition.key, definition]));
      const targets = keys ?? [...definitions.keys()];
      const issues: $ZodIssue[] = [];
      targets.forEach((key, index) => {
        if (!definitions.has(key)) {
          issues.push({
            code: "custom",
            path: ["keys", index],
            message: validationMessage("validation.settingsWrongGroup"),
          });
        }
      });
      recordAuditDiff({ meta: { group: group.id } });
      if (issues.length > 0) return { valid: false, issues } as const;

      recordAuditDiff({ redaction: { allowRequestFields: ["keys"] } });
      await write(
        db.transaction(async (tx) => {
          await lockSettingsGroup(tx, group.id);
          const deleted = await tx
            .delete(configs)
            .where(inArray(configs.configKey, targets))
            .returning({ key: configs.configKey, raw: configs.configValue });
          return {
            result: undefined,
            cacheKeys: targets,
            diff: {
              before: Object.fromEntries(
                deleted.map(({ key, raw }) => [
                  key,
                  toSettingAuditValue(definitions.get(key)!, raw),
                ]),
              ),
              after: Object.fromEntries(deleted.map(({ key }) => [key, null])),
            },
          };
        }),
      );
      return { valid: true, group: await readGroup(group) } as const;
    },
  };
}
