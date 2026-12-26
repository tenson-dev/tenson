import {
  DEFAULT_REGIONAL_PREFERENCES,
  type Locale,
  LOCALE_COOKIE,
  type RegionalPreferences,
  resolveRegionalPreferences,
  type StoredRegionalPreferences,
  TIMEZONE_COOKIE,
} from "@tenson/shared/i18n";
import { defaultLocaleSetting, defaultTimezoneSetting } from "@tenson/shared/settings";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { createFormatter, createTranslator } from "use-intl/core";

import en from "../../i18n/messages/en-US";
import ja from "../../i18n/messages/ja-JP";
import zh from "../../i18n/messages/zh-CN";
import type { SettingsReader } from "../../modules/settings/reader";
import { withTimeout } from "../async-utils";
import type { AppBindings } from "./openapi";

const messages = { "zh-CN": zh, "en-US": en, "ja-JP": ja };

// Leave time for authentication and rendering within the Admin SSR request deadline.
const REQUEST_REGIONAL_DEFAULTS_TIMEOUT_MS = 1000;

export function createApiTranslator(locale: Locale) {
  return createTranslator({ locale, messages: messages[locale] });
}

export function createApiFormatter({ locale, timezone }: RegionalPreferences) {
  return createFormatter({ locale, timeZone: timezone });
}

export function getRequestPreferences(c: Context<AppBindings>): RegionalPreferences {
  return c.get("preferences") ?? DEFAULT_REGIONAL_PREFERENCES;
}

export async function getSystemRegionalPreferences(
  settings: Pick<SettingsReader, "get">,
): Promise<RegionalPreferences> {
  const [locale, timezone] = await Promise.all([
    settings.get(defaultLocaleSetting),
    settings.get(defaultTimezoneSetting),
  ]);
  return { locale, timezone };
}

export function applyRequestPreferences(
  c: Context<AppBindings>,
  {
    user,
    impersonating = false,
  }: {
    user?: StoredRegionalPreferences;
    impersonating?: boolean;
  } = {},
) {
  const defaults = c.get("defaultPreferences");
  const preferences = resolveRegionalPreferences({
    acceptLanguage: c.req.header("accept-language"),
    timezoneHeader: c.req.header("x-timezone"),
    localeCookie: getCookie(c, LOCALE_COOKIE),
    timezoneCookie: getCookie(c, TIMEZONE_COOKIE),
    user,
    impersonating,
    browserAcceptLanguage: c.req.header("x-browser-accept-language"),
    defaultLocale: defaults?.locale,
    defaultTimezone: defaults?.timezone,
  });
  c.set("preferences", preferences);
  c.header("Content-Language", preferences.locale);
}

export function createRequestPreferencesMiddleware(settings: SettingsReader) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const defaults = await withTimeout(REQUEST_REGIONAL_DEFAULTS_TIMEOUT_MS, () =>
      getSystemRegionalPreferences(settings),
    ).catch(() => DEFAULT_REGIONAL_PREFERENCES);

    c.set("defaultPreferences", defaults);
    c.header("Vary", "Accept-Language, X-Timezone, Cookie, X-Browser-Accept-Language", {
      append: true,
    });
    applyRequestPreferences(c);
    await next();
  });
}
