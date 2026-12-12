import { publicSettingsDefaults } from "@workspace/shared/settings";
import { expect, it } from "vitest";

import { getAdminDocumentTitle } from "@/i18n/document-title";
import { loadAdminMessages } from "@/i18n/messages";

it("formats localized page titles with the same site name and uses the name alone for the root", async () => {
  const locale = "zh-CN";
  const context = {
    publicSettings: { ...publicSettingsDefaults, siteName: "North Star / 北极星" },
    regional: { locale, timezone: "Asia/Shanghai", messages: await loadAdminMessages(locale) },
  } as const;

  expect(getAdminDocumentTitle(context, "auth.loginTitle")).toBe(
    "管理后台登录 - North Star / 北极星",
  );
  expect(getAdminDocumentTitle(context, "system.settings.title")).toBe(
    "系统设置 - North Star / 北极星",
  );
  expect(getAdminDocumentTitle(context)).toBe("North Star / 北极星");
});
