import { getValidationIssueParams } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import {
  defineSetting,
  defineSettingGroup,
  defineSettingsRegistry,
  type SettingGroup,
  allowSessionModelOverrideSetting,
  agentSettings,
  agentSettingsRegistry,
  isSensitiveConfigKey,
  managedSettings,
  systemSettings,
  exportMaxRowsSetting,
  passwordMinLengthSetting,
  publicSettingsDefaults,
  publicSettingsSchema,
  siteNameSetting,
  storageMaxBytesSetting,
} from "@tenson/shared/settings";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

const metadata = {
  group: "general",
  name: "Test setting",
  labelKey: "settings.fields.example.label",
  descriptionKey: "settings.fields.example.description",
};

describe("System Setting registry", () => {
  it("projects only the public setting aliases and keeps their inferred types", () => {
    expectTypeOf(publicSettingsDefaults.siteName).toEqualTypeOf<string>();
    expectTypeOf(publicSettingsDefaults.defaultLocale).toEqualTypeOf<Locale>();
    expectTypeOf(publicSettingsDefaults.defaultTimezone).toEqualTypeOf<string>();
    const settings = {
      ...publicSettingsDefaults,
      siteName: "Example",
      defaultLocale: "en-US",
      defaultTimezone: "Europe/Paris",
    };
    expect(publicSettingsSchema.parse({ ...settings, hidden: "omitted" })).toEqual(settings);
    expect(siteNameSetting.parseStored("  Example   ")).toEqual({ success: true, data: "Example" });
    expect(siteNameSetting.parseStored("   ").success).toBe(false);
    expect(siteNameSetting.parseStored("x".repeat(61)).success).toBe(false);
  });

  it("publishes the numeric User password minimum within its allowed setting range", () => {
    expectTypeOf(publicSettingsDefaults.passwordMinLength).toEqualTypeOf<number>();
    expect(publicSettingsDefaults.passwordMinLength).toBe(8);
    expect(passwordMinLengthSetting.parseStored("64")).toEqual({ success: true, data: 64 });
    for (const invalid of ["7", "65", "10.5", "1e1"]) {
      expect(passwordMinLengthSetting.parseStored(invalid).success).toBe(false);
    }
  });

  it("projects public brand assets and rejects unsafe URLs and unsupported theme presets", () => {
    const branding = {
      ...publicSettingsDefaults,
      logoUrl: "https://assets.example.test/logo.png",
      faviconUrl: "/images/favicon.png",
      primaryColor: "emerald",
      radiusPreset: "rounded",
    };
    expect(publicSettingsSchema.parse(branding)).toEqual(branding);
    for (const logoUrl of [
      "javascript:alert(1)",
      "http://assets.example.test/logo.png",
      "//assets.example.test/logo.png",
      "/\\assets.example.test/logo.png",
      "https://user:password@assets.example.test/logo.png",
    ]) {
      expect(publicSettingsSchema.safeParse({ ...branding, logoUrl }).success).toBe(false);
    }
    expect(publicSettingsSchema.safeParse({ ...branding, primaryColor: "red" }).success).toBe(
      false,
    );
    expect(publicSettingsSchema.safeParse({ ...branding, radiusPreset: "999rem" }).success).toBe(
      false,
    );
  });

  it("exposes the Zod upper limit for localized validation", () => {
    const invalid = siteNameSetting.schema.safeParse("x".repeat(61));
    if (invalid.success) throw new Error("Expected the site name to exceed the limit");
    expect(getValidationIssueParams(invalid.error.issues[0]!)).toEqual({ max: 60 });
  });

  it("keeps password policy values readable and custom password configs sensitive", () => {
    for (const key of [
      "sys.user.initPasswordMinLength",
      "sys.user.passwordRequireUppercase",
      "sys.user.passwordRequireLowercase",
      "sys.user.passwordRequireSymbol",
      "sys.user.passwordHistory",
      "sys.user.passwordExpiryDays",
    ]) {
      expect(isSensitiveConfigKey(key), key).toBe(false);
    }
    expect(isSensitiveConfigKey("custom.api_password")).toBe(true);
  });

  it("requires explicit sensitivity for matching keys regardless of visibility", () => {
    const setting = defineSetting({
      ...metadata,
      key: "example.passwordLimit",
      type: "integer",
      schema: z.int(),
      defaultValue: 8,
    });
    for (const definition of [
      setting,
      { ...setting, visibility: "public" as const, publicName: "passwordLimit" },
    ]) {
      expect(() =>
        defineSettingsRegistry([
          { id: "general", labelKey: "settings.groups.general", settings: [definition] },
        ]),
      ).toThrow("example.passwordLimit must declare sensitive: true or sensitive: false");
    }
  });

  it("rejects sensitive public declarations while applying registry and generic sensitivity", () => {
    const confidential = defineSetting({
      ...metadata,
      key: "billing.connection",
      type: "string",
      schema: z.string().min(1),
      defaultValue: "example",
      sensitive: true,
    });
    const registry = defineSettingsRegistry([
      defineSettingGroup({
        id: "general",
        labelKey: "settings.groups.general",
        settings: [siteNameSetting, confidential],
      }),
    ]);

    expect(registry.isSensitiveKey(confidential.key)).toBe(true);
    expect(registry.isSensitiveKey("mailer.password")).toBe(true);
    expect(registry.isSensitiveKey(siteNameSetting.key)).toBe(false);
    expect(Object.keys(registry.publicDefaults)).toEqual(["siteName"]);
    expect(() =>
      defineSettingsRegistry([
        {
          ...registry.groups[0],
          settings: [
            // @ts-expect-error Runtime validation also covers declarations from untyped extensions.
            { ...confidential, visibility: "public", publicName: "connection" },
          ],
        },
      ]),
    ).toThrow("Sensitive System Setting cannot be public");
  });

  it("rejects duplicate keys, even when both definitions are valid", () => {
    expect(() =>
      defineSettingsRegistry([
        {
          id: "general",
          labelKey: "settings.groups.general",
          settings: [siteNameSetting, siteNameSetting],
        },
      ]),
    ).toThrow("Duplicate System Setting sys.name");
  });

  it("validates stored decimal integers, booleans, strings, and enums by their schemas", () => {
    const integer = defineSetting({
      ...metadata,
      key: "example.integer",
      type: "integer",
      schema: z.int().min(0).max(5),
      defaultValue: 0,
    });
    const boolean = defineSetting({
      ...metadata,
      key: "example.boolean",
      type: "boolean",
      schema: z.boolean(),
      defaultValue: false,
    });
    const status = defineSetting({
      ...metadata,
      key: "example.status",
      type: "enum",
      schema: z.enum(["active", "paused"]),
      options: [{ value: "active" }, { value: "paused" }],
      defaultValue: "active",
    });

    expect(integer.parseStored(integer.serialize(5))).toEqual({ success: true, data: 5 });
    for (const invalid of ["", " ", "2e0", "1.0", "1\n", "-0", "6"]) {
      expect(integer.parseStored(invalid).success).toBe(false);
    }
    expect(boolean.parseStored(boolean.serialize(false))).toEqual({ success: true, data: false });
    expect(boolean.parseStored("yes").success).toBe(false);
    expect(status.parseStored(status.serialize("paused"))).toEqual({
      success: true,
      data: "paused",
    });
    expect(status.parseStored("missing").success).toBe(false);
  });

  it("declares strict-db non-negative integer settings for export rows and storage capacity caps", () => {
    expect(exportMaxRowsSetting.readPolicy).toBe("strict-db");
    expect(exportMaxRowsSetting.defaultValue).toBe(0);
    expect(exportMaxRowsSetting.parseStored("0")).toEqual({ success: true, data: 0 });
    expect(exportMaxRowsSetting.parseStored("50000")).toEqual({ success: true, data: 50000 });
    expect(exportMaxRowsSetting.parseStored("-1").success).toBe(false);

    expect(storageMaxBytesSetting.readPolicy).toBe("strict-db");
    expect(storageMaxBytesSetting.defaultValue).toBe(0);
    expect(storageMaxBytesSetting.parseStored("0")).toEqual({ success: true, data: 0 });
    expect(storageMaxBytesSetting.parseStored("1073741824")).toEqual({
      success: true,
      data: 1073741824,
    });
    expect(storageMaxBytesSetting.parseStored("-1").success).toBe(false);
  });

  it("declares strict-db boolean setting for session-level Agent Model override", () => {
    const { key } = allowSessionModelOverrideSetting;
    expect(systemSettings.getGroup("agent")).toBeUndefined();
    expect(systemSettings.get(key)).toBeUndefined();
    expect(agentSettingsRegistry.getGroup("agent")).toBe(agentSettings);
    expect(agentSettingsRegistry.get(key)).toBe(allowSessionModelOverrideSetting);
    expect(agentSettingsRegistry.get(siteNameSetting.key)).toBeUndefined();
    expect(managedSettings.get(key)).toBe(allowSessionModelOverrideSetting);
    expect(managedSettings.get(siteNameSetting.key)).toBe(siteNameSetting);
    expect(agentSettings.id).toBe("agent");
    expect(allowSessionModelOverrideSetting.key).toBe("agent.allowSessionModelOverride");
    expect(allowSessionModelOverrideSetting.readPolicy).toBe("strict-db");
    expect(allowSessionModelOverrideSetting.defaultValue).toBe(true);
    expect(allowSessionModelOverrideSetting.visibility).toBe("internal");
    expect(allowSessionModelOverrideSetting.parseStored("true")).toEqual({
      success: true,
      data: true,
    });
    expect(allowSessionModelOverrideSetting.parseStored("false")).toEqual({
      success: true,
      data: false,
    });
    expect(allowSessionModelOverrideSetting.parseStored("yes").success).toBe(false);
  });

  it("registers the declarative Agent Settings groups and Agent retention settings", () => {
    expect(agentSettingsRegistry.groups.map((g) => g.id)).toEqual(["agent", "metering"]);

    const allGroups: readonly SettingGroup[] = [
      ...systemSettings.groups,
      ...agentSettingsRegistry.groups,
    ];
    for (const group of allGroups) {
      const keys = new Set(group.settings.map((s) => s.key));
      for (const section of group.sections ?? []) {
        for (const key of section.keys) {
          expect(keys.has(key)).toBe(true);
        }
      }
      for (const setting of group.settings) {
        if (!setting.dependsOn) continue;
        expect(keys.has(setting.dependsOn.key)).toBe(true);
      }
    }

    const meteringMode = agentSettingsRegistry.get("agent.metering.enforcementMode");
    expect(meteringMode?.group).toBe("metering");
    expect(meteringMode?.defaultValue).toBe("enforce");
    expect(meteringMode?.parseStored("observe")).toEqual({ success: true, data: "observe" });
    expect(meteringMode?.parseStored("invalid").success).toBe(false);

    for (const key of [
      "agent.retention.runsDays",
      "agent.retention.evaluationsDays",
      "agent.retention.archivedThreadsDays",
    ]) {
      const setting = systemSettings.get(key);
      expect(setting?.group).toBe("retention");
      expect(setting?.readPolicy).toBe("strict-db");
      expect(setting?.defaultValue).toBe(0);
    }
  });
});
