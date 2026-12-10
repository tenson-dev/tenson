import {
  DEFAULT_LOCALE,
  DEFAULT_TIMEZONE,
  type Locale,
  LOCALE_COOKIE,
  type RegionalPreferences,
  resolveRegionalPreferences,
  type StoredRegionalPreferences,
  TIMEZONE_COOKIE,
} from "@workspace/shared/i18n";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { createFormatter, createTranslator } from "use-intl/core";

import en from "../i18n/messages/en-US";
import ja from "../i18n/messages/ja-JP";
import zh from "../i18n/messages/zh-CN";
import type { AppBindings } from "./openapi";

const messages = { "zh-CN": zh, "en-US": en, "ja-JP": ja };

export function createApiTranslator(locale: Locale) {
  return createTranslator({ locale, messages: messages[locale] });
}

export function createApiFormatter({ locale, timezone }: RegionalPreferences) {
  return createFormatter({ locale, timeZone: timezone });
}

export function getRequestPreferences(c: Context<AppBindings>): RegionalPreferences {
  return c.get("preferences") ?? { locale: DEFAULT_LOCALE, timezone: DEFAULT_TIMEZONE };
}

export function applyRequestPreferences(
  c: Context<AppBindings>,
  {
    defaultTimezone = c.get("defaultTimezone"),
    user,
    impersonating = false,
  }: { defaultTimezone?: string; user?: StoredRegionalPreferences; impersonating?: boolean } = {},
) {
  const preferences = resolveRegionalPreferences({
    acceptLanguage: c.req.header("accept-language"),
    timezoneHeader: c.req.header("x-timezone"),
    localeCookie: getCookie(c, LOCALE_COOKIE),
    timezoneCookie: getCookie(c, TIMEZONE_COOKIE),
    user,
    impersonating,
    browserAcceptLanguage: c.req.header("x-browser-accept-language"),
    defaultTimezone,
  });
  c.set("preferences", preferences);
  c.header("Content-Language", preferences.locale);
}

export function createRequestPreferencesMiddleware(defaultTimezone = DEFAULT_TIMEZONE) {
  return createMiddleware<AppBindings>(async (c, next) => {
    c.set("defaultTimezone", defaultTimezone);
    c.header("Vary", "Accept-Language, X-Timezone, Cookie, X-Browser-Accept-Language", {
      append: true,
    });
    applyRequestPreferences(c);
    await next();
  });
}
