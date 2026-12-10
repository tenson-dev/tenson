import { DEFAULT_TIMEZONE, resolveLocale } from "@workspace/shared/i18n";

import { createAdminTranslator, loadAdminMessages } from "./messages";
import { getBrowserApiHeaders } from "./preferences";

export async function loadBrowserTranslator() {
  const headers = getBrowserApiHeaders();
  const locale = resolveLocale(headers["accept-language"]);
  return createAdminTranslator({
    locale,
    timezone: headers["x-timezone"] ?? DEFAULT_TIMEZONE,
    messages: await loadAdminMessages(locale),
  });
}
