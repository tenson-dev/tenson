import { z } from "zod";

import { isSensitiveKey } from "../redaction";

export type SettingValue = string | number | boolean;
export type SettingReadPolicy = "cached-fallback" | "strict-db";

type SettingExposure =
  | { visibility: "public"; publicName: string; sensitive?: false }
  | { visibility?: "internal"; publicName?: never; sensitive?: boolean };

interface EnumOption {
  readonly value: string;
  readonly labelKey?: string;
}

export interface SettingNumberRange {
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

export interface SettingDependency {
  readonly key: string;
  readonly equals: SettingValue;
}

export interface SettingGroupSection {
  readonly id: string;
  readonly titleKey: string;
  readonly keys: readonly string[];
}

type SettingInput =
  | { type: "string"; schema: z.ZodType<string>; widget?: "timezone" | "textarea" | "role-codes" }
  | {
      type: "integer";
      schema: z.ZodType<number>;
      numberRange?: SettingNumberRange;
      widget?: "bytes";
    }
  | { type: "boolean"; schema: z.ZodType<boolean> }
  | {
      type: "enum";
      schema: z.ZodType<string>;
      options: readonly EnumOption[];
      widget?: "segmented";
    };

type SettingDeclaration = SettingExposure &
  SettingInput & {
    key: string;
    group: string;
    name: string;
    labelKey: string;
    descriptionKey: string;
    defaultValue: SettingValue;
    readPolicy?: SettingReadPolicy;
    dependsOn?: SettingDependency;
  };

export type SettingDefinition = SettingDeclaration & {
  parseStored: (value: string) => z.ZodSafeParseResult<SettingValue>;
  serialize: (value: SettingValue) => string;
};

export interface SettingGroup {
  readonly id: string;
  readonly labelKey: string;
  readonly descriptionKey?: string;
  readonly sections?: readonly SettingGroupSection[];
  readonly settings: readonly SettingDefinition[];
}

export function defineSetting<const Definition extends SettingDeclaration>(
  definition: Definition & { defaultValue: z.output<Definition["schema"]> },
) {
  return {
    ...definition,
    parseStored(raw: string): z.ZodSafeParseResult<z.output<Definition["schema"]>> {
      let input: unknown = raw;
      // Reject coercions such as an empty string, scientific notation, or "false" as truthy.
      if (definition.type === "integer") {
        const digits = raw.startsWith("-") ? raw.slice(1) : raw;
        const value = Number(raw);
        if (
          digits.length > 0 &&
          !/[^0-9]/.test(digits) &&
          Number.isSafeInteger(value) &&
          !Object.is(value, -0)
        ) {
          input = value;
        }
      }
      if (definition.type === "boolean") {
        if (raw === "true") input = true;
        if (raw === "false") input = false;
      }
      return definition.schema.safeParse(input) as z.ZodSafeParseResult<
        z.output<Definition["schema"]>
      >;
    },
    serialize(value: SettingValue): string {
      return String(value);
    },
  };
}

export function defineSettingGroup<const Group extends SettingGroup>(group: Group): Group {
  return group;
}

type PublicDefinition<Groups extends readonly SettingGroup[]> = Extract<
  Groups[number]["settings"][number],
  { visibility: "public" }
>;
type PublicShape<Groups extends readonly SettingGroup[]> = {
  [Definition in PublicDefinition<Groups> as Definition["publicName"]]: Definition["schema"];
};
type PublicDefaults<Groups extends readonly SettingGroup[]> = {
  [Definition in PublicDefinition<Groups> as Definition["publicName"]]: z.output<
    Definition["schema"]
  >;
};

export function defineSettingsRegistry<const Groups extends readonly SettingGroup[]>(
  groups: Groups,
) {
  const groupsById = new Map<string, SettingGroup>();
  const settingsByKey = new Map<string, SettingDefinition>();
  const publicEntries: Array<Extract<SettingDefinition, { visibility: "public" }>> = [];
  const publicNames = new Set<string>();
  for (const group of groups) {
    if (groupsById.has(group.id)) throw new Error("Duplicate System Setting group " + group.id);
    groupsById.set(group.id, group);
    for (const definition of group.settings) {
      const { key, defaultValue } = definition;
      if (definition.group !== group.id)
        throw new Error("Incorrect group for System Setting " + key);
      if (settingsByKey.has(key)) throw new Error("Duplicate System Setting " + key);
      // A name can describe a credential or a policy governing it. Require the author to decide.
      if (definition.sensitive === undefined && isSensitiveKey(key)) {
        throw new Error(`System Setting ${key} must declare sensitive: true or sensitive: false`);
      }
      const parsed = definition.parseStored(definition.serialize(defaultValue));
      if (!parsed.success || !Object.is(parsed.data, defaultValue)) {
        throw new Error("Invalid default for System Setting " + key);
      }
      settingsByKey.set(key, definition);

      if (definition.visibility !== "public") continue;
      if (definition.sensitive) {
        throw new Error("Sensitive System Setting cannot be public: " + key);
      }
      if (!definition.publicName || publicNames.has(definition.publicName)) {
        throw new Error("Invalid or duplicate public name for System Setting " + key);
      }
      publicNames.add(definition.publicName);
      publicEntries.push(definition);
    }
  }

  // TypeScript cannot preserve literal object keys through Object.fromEntries.
  const publicShape = Object.fromEntries(
    publicEntries.map((setting) => [setting.publicName, setting.schema]),
  ) as PublicShape<Groups>;
  const publicDefaults = Object.fromEntries(
    publicEntries.map((setting) => [setting.publicName, setting.defaultValue]),
  ) as PublicDefaults<Groups>;

  return {
    groups,
    getGroup: (id: string) => groupsById.get(id),
    get: (key: string) => settingsByKey.get(key),
    isSensitiveKey: (key: string) => {
      const definition = settingsByKey.get(key);
      return definition ? definition.sensitive === true : isSensitiveKey(key);
    },
    publicEntries,
    publicSchema: z.object(publicShape),
    publicDefaults,
  };
}
