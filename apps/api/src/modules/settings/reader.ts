import { ERROR_CODES } from "@workspace/shared";
import {
  type PublicSettings,
  publicSettingsSchema,
  type SettingDefinition,
  type SettingValue,
  systemSettings,
} from "@workspace/shared/settings";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import type { ConfigValues } from "../configs/values";

type ValueFor<Definition extends SettingDefinition> = z.output<Definition["schema"]>;
type ResolvedSetting<Value extends SettingValue> = { source: "default" | "config"; value: Value };
type Resolution<Value extends SettingValue> = ResolvedSetting<Value> | { source: "invalid" };
type CachedSetting = SettingDefinition & { readPolicy?: "cached-fallback" };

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
    const fallback = {
      source: "default" as const,
      value: definition.defaultValue as ValueFor<Definition>,
    };
    const strict = definition.readPolicy === "strict-db";
    const row = await (strict
      ? values.queryValue(definition.key)
      : values.getByKey(definition.key));
    if (!row) return fallback;

    const parsed = definition.parseStored(row.configValue);
    if (parsed.success) return { source: "config", value: parsed.data as ValueFor<Definition> };
    return strict ? { source: "invalid" } : fallback;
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
