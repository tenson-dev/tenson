import type { Locale } from "@tenson/shared/i18n";

import type { AdminMessages } from "@/i18n/messages";
import en from "@/i18n/messages/en-US";
import ja from "@/i18n/messages/ja-JP";
import zh from "@/i18n/messages/zh-CN";

export const catalogs = { "en-US": en, "zh-CN": zh, "ja-JP": ja } satisfies Record<
  Locale,
  AdminMessages
>;
