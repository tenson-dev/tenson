import { ERROR_CODES } from "@tenson/shared";
import {
  type PublicSettings,
  publicSettingsSchema,
  type SettingDefinition,
  type SettingValue,
  systemSettings,
} from "@tenson/shared/settings";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import type { ConfigValue, ConfigValues } from "../configs/values";

type ValueFor<Definition extends SettingDefinition> = z.output<Definition["schema"]>;
type ResolvedSetting<Value extends SettingValue> = { source: "default" | "config"; value: Value };
type Resolution<Value extends SettingValue> = ResolvedSetting<Value> | { source: "invalid" };
type CachedSetting = SettingDefinition & { readPolicy?: "cached-fallback" };

function parseSettingRow<Definition extends SettingDefinition>(
  definition: Definition,
  row: ConfigValue | null | undefined,
): Resolution<ValueFor<Definition>> {
  const fallback = {
    source: "default" as const,
    value: definition.defaultValue as ValueFor<Definition>,
  };
  if (!row) return fallback;
  const parsed = definition.parseStored(row.configValue);
  if (parsed.success) return { source: "config", value: parsed.data as ValueFor<Definition> };
  return definition.readPolicy === "strict-db" ? { source: "invalid" } : fallback;
}

export function createSettingsReader(values: ConfigValues) {
  function resolve<Definition extends CachedSetting>(
    definition: Definition,
  ): Promise<ResolvedSetting<ValueFor<Definition>>>;
  function resolve<Definition extends SettingDefinition>(
    definition: Definition,
  ): Promise<Resolution<ValueFor<Definition>>>;
  async function resolve<Definition extends SettingDefinition>(
    definition: Definition,
  ): Promise<Resolution<ValueFor<Definition>>> {
    const strict = definition.readPolicy === "strict-db";
    const row = await (strict
      ? values.queryValue(definition.key)
      : values.getByKey(definition.key));
    return parseSettingRow(definition, row);
  }

  async function resolveMany<const Definitions extends Record<string, SettingDefinition>>(
    definitions: Definitions,
  ): Promise<{ [K in keyof Definitions]: Resolution<ValueFor<Definitions[K]>> }> {
    const entries = Object.entries(definitions) as Array<[keyof Definitions, SettingDefinition]>;
    const strictKeys = entries
      .filter(([, def]) => def.readPolicy === "strict-db")
      .map(([, def]) => def.key);
    const cachedEntries = entries.filter(([, def]) => def.readPolicy !== "strict-db");

    const [strictRows, cachedRows] = await Promise.all([
      strictKeys.length > 0 ? values.queryValues(strictKeys) : Promise.resolve(new Map()),
      Promise.all(
        cachedEntries.map(async ([, def]) => [def.key, await values.getByKey(def.key)] as const),
      ),
    ]);
    const cachedMap = new Map(cachedRows);
    const result = {} as { [K in keyof Definitions]: Resolution<ValueFor<Definitions[K]>> };
    for (const [name, def] of entries) {
      const row = def.readPolicy === "strict-db" ? strictRows.get(def.key) : cachedMap.get(def.key);
      result[name] = parseSettingRow(def, row) as Resolution<ValueFor<Definitions[typeof name]>>;
    }
    return result;
  }

  async function loadPublic(): Promise<PublicSettings> {
    const entries = await Promise.all(
      systemSettings.publicEntries.map(async (definition) => {
        const setting = await resolve(definition);
        if (setting.source === "invalid") {
          throw new DomainError(503, "SERVICE_UNAVAILABLE", "errors.unavailable");
        }
        return [definition.publicName, setting.value] as const;
      }),
    );
    return publicSettingsSchema.parse(Object.fromEntries(entries));
  }

  return {
    resolve,
    resolveMany,
    async get<Definition extends CachedSetting>(
      definition: Definition,
    ): Promise<ValueFor<Definition>> {
      return (await resolve(definition)).value;
    },
    async getPublic(): Promise<PublicSettings> {
      if (systemSettings.publicEntries.some((setting) => setting.readPolicy === "strict-db")) {
        return loadPublic();
      }
      // Parse cached data again to project the exact public keys, independent of Redis contents.
      return publicSettingsSchema.parse(await values.getPublic(loadPublic));
    },
  };
}

export type SettingsReader = ReturnType<typeof createSettingsReader>;

export async function resolveStrictSetting<Definition extends SettingDefinition>(
  settings: SettingsReader,
  definition: Definition,
): Promise<ValueFor<Definition>> {
  const resolved = await settings.resolve(definition);
  if (resolved.source === "invalid") {
    throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
  }
  return resolved.value;
}

export async function resolveStrictSettings<
  const Definitions extends Record<string, SettingDefinition>,
>(
  settings: SettingsReader,
  definitions: Definitions,
): Promise<{ [K in keyof Definitions]: ValueFor<Definitions[K]> }> {
  const resolved = await settings.resolveMany(definitions);
  const result = {} as { [K in keyof Definitions]: ValueFor<Definitions[K]> };
  for (const [name, entry] of Object.entries(resolved) as Array<
    [keyof Definitions, Resolution<SettingValue>]
  >) {
    if (entry.source === "invalid") {
      throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
    }
    result[name] = entry.value as ValueFor<Definitions[typeof name]>;
  }
  return result;
}
