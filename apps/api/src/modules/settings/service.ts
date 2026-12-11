import { type Database, schema } from "@workspace/db";
import { REDACTED_VALUE, validationMessage } from "@workspace/shared";
import {
  isSensitiveConfigKey,
  type SettingDefinition,
  type SettingGroup,
  type SettingValue,
  systemSettings,
} from "@workspace/shared/settings";
import { eq, inArray, sql } from "drizzle-orm";
import type { $ZodIssue } from "zod/v4/core";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import type { ConfigValues } from "../configs/values";
import type { SettingGroupDto, SettingItemDto } from "./schema";

interface SettingRow {
  configKey: string;
  configValue: string;
  updatedAt: Date;
  updatedByName: string | null;
}

const configs = schema.sysConfigs;

// A row lock cannot serialize a group's first override. The same transaction lock guards
// managed Config creation while existing rows retain their ordinary PostgreSQL row locks.
export function lockSettingsGroup(tx: DatabaseTransaction, group: string) {
  return tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('system-settings'), hashtext(${group}))`,
  );
}

export function requireSettingsGroup(id: string): SettingGroup {
  const group = systemSettings.getGroup(id);
  if (!group) throw DomainError.notFound("errors.settingsGroupNotFound");
  return group;
}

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
  };
}

export function toSettingAuditValue(definition: SettingDefinition, raw: string): SettingValue {
  if (isSensitiveConfigKey(definition.key)) return REDACTED_VALUE;
  const parsed = definition.parseStored(raw);
  return parsed.success ? parsed.data : raw;
}

export function createSettingsService(db: Database, values: ConfigValues) {
  async function queryRows(keys: readonly string[]) {
    const rows = await db
      .select({
        configKey: configs.configKey,
        configValue: configs.configValue,
        updatedAt: configs.updatedAt,
        updatedByName: schema.sysUsers.name,
      })
      .from(configs)
      .leftJoin(schema.sysUsers, eq(configs.updatedBy, schema.sysUsers.id))
      .where(inArray(configs.configKey, keys));
    return new Map(rows.map((row) => [row.configKey, row]));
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
      const groups = systemSettings.groups;
      const rows = await queryRows(groups.flatMap((group) => group.settings.map(({ key }) => key)));
      return { groups: groups.map((group) => toGroup(group, rows)) };
    },

    async update(id: string, patch: Record<string, unknown>, actorUserId: string) {
      const group = requireSettingsGroup(id);
      const issues: $ZodIssue[] = [];
      const entries: Array<{ definition: SettingDefinition; raw: string }> = [];
      const allowRequestFields: string[] = [];
      for (const [key, input] of Object.entries(patch)) {
        const definition = systemSettings.get(key);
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

      const changed = await db.transaction(async (tx) => {
        await lockSettingsGroup(tx, group.id);
        const previous = await tx
          .select({
            key: configs.configKey,
            raw: configs.configValue,
            isBuiltin: configs.isBuiltin,
          })
          .from(configs)
          .where(
            inArray(
              configs.configKey,
              entries.map(({ definition }) => definition.key),
            ),
          )
          .for("update");
        const byKey = new Map(previous.map((row) => [row.key, row]));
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
        return mutations.map(({ definition, raw }) => {
          const prior = byKey.get(definition.key);
          return {
            key: definition.key,
            before: prior ? toSettingAuditValue(definition, prior.raw) : null,
            after: toSettingAuditValue(definition, raw),
          };
        });
      });

      await recordCommittedAuditDiff({
        before: Object.fromEntries(changed.map(({ key, before }) => [key, before])),
        after: Object.fromEntries(changed.map(({ key, after }) => [key, after])),
      });
      // An earlier attempt can have committed these values before its cache invalidation failed.
      await values.invalidate(...entries.map(({ definition }) => definition.key));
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
      const deleted = await db.transaction(async (tx) => {
        await lockSettingsGroup(tx, group.id);
        return tx
          .delete(configs)
          .where(inArray(configs.configKey, targets))
          .returning({ key: configs.configKey, raw: configs.configValue });
      });
      await recordCommittedAuditDiff({
        before: Object.fromEntries(
          deleted.map(({ key, raw }) => [key, toSettingAuditValue(definitions.get(key)!, raw)]),
        ),
        after: Object.fromEntries(deleted.map(({ key }) => [key, null])),
      });
      // A retry after a committed delete must still invalidate the selected cache entries.
      await values.invalidate(...targets);
      return { valid: true, group: await readGroup(group) } as const;
    },
  };
}
