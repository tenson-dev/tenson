import type { Locale, RegionalPreferences } from "@workspace/shared/i18n";
import { createTranslator } from "use-intl/core";

import type messages from "./messages/zh-CN";

export type AdminMessages = typeof messages;

declare module "use-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: AdminMessages;
  }
}

export const ADMIN_LOCALE_OPTIONS = [
  { value: "zh-CN", label: "简体中文" },
  { value: "en-US", label: "English" },
  { value: "ja-JP", label: "日本語" },
] as const satisfies readonly { value: Locale; label: string }[];

const loadByLocale = {
  "zh-CN": () => import("./messages/zh-CN"),
  "en-US": () => import("./messages/en-US"),
  "ja-JP": () => import("./messages/ja-JP"),
} satisfies Record<Locale, () => Promise<{ default: AdminMessages }>>;

export async function loadAdminMessages(locale: Locale): Promise<AdminMessages> {
  return (await loadByLocale[locale]()).default;
}

export function createAdminTranslator(
  preferences: RegionalPreferences & { messages: AdminMessages },
) {
  return createTranslator({
    locale: preferences.locale,
    timeZone: preferences.timezone,
    messages: preferences.messages,
  });
}
