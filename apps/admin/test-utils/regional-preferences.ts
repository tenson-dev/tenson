import { DEFAULT_REGIONAL_PREFERENCES } from "@workspace/shared/i18n";

import { bindBrowserRegionalPreferences } from "../src/i18n/browser-regional-preferences";
import { createAdminTranslator } from "../src/i18n/messages";
import messages from "../src/i18n/messages/zh-CN";

export function bindTestRegionalPreferences() {
  const translate = createAdminTranslator({ ...DEFAULT_REGIONAL_PREFERENCES, messages });
  return bindBrowserRegionalPreferences({
    getHeaders: () => ({}),
    getPresentation: () => ({ locale: DEFAULT_REGIONAL_PREFERENCES.locale, translate }),
  });
}
