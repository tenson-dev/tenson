import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import {
  formatTimeZoneCookie,
  isTimeZone,
  LOCALE_COOKIE,
  type Locale,
  type RegionalPreferences,
  type RegionalPreferenceSources,
  readTimeZoneCookie,
  resolveFixedTimeZone,
  resolveRegionalPreferences,
  TIMEZONE_COOKIE,
} from "@tenson/shared/i18n";
import type { PublicSettings } from "@tenson/shared/settings";
import { createCookieStorage } from "@ui-sdk/core";

import type { AdminBootstrap } from "../lib/auth/auth-bootstrap";
import { type AdminMessages, loadAdminMessages } from "./messages";

type PreferenceUser = Pick<AdminBootstrap, "locale" | "timezone" | "impersonatedBy">;

export interface AdminPreferences extends RegionalPreferences {
  defaultTimezone: string;
  timezonePreference: string | null;
  authenticated: boolean;
  impersonating: boolean;
  messages: AdminMessages;
}

export function readPreferenceCookies(cookie?: string | null) {
  return {
    localeCookie: createCookieStorage(LOCALE_COOKIE, { cookie }).get(),
    timezoneCookie: createCookieStorage(TIMEZONE_COOKIE, { cookie }).get(),
  };
}

const getPreferenceSources = createIsomorphicFn()
  .server(() => ({
    ...readPreferenceCookies(getRequestHeader("cookie")),
    browserAcceptLanguage: getRequestHeader("accept-language"),
    timezoneHeader: getRequestHeader("x-timezone"),
  }))
  .client(() => ({
    ...readPreferenceCookies(),
    browserAcceptLanguage: navigator.languages.join(","),
  }));

type AdminPreferenceSources = RegionalPreferenceSources & { defaultTimezone: string };

export function resolveAdminPreferences(
  sources: AdminPreferenceSources,
  user: PreferenceUser | null,
) {
  const impersonating = Boolean(user?.impersonatedBy);
  const timezonePreference = resolveFixedTimeZone(
    readTimeZoneCookie(sources.timezoneCookie),
    impersonating ? null : user?.timezone,
  );

  return {
    ...resolveRegionalPreferences({ ...sources, user, impersonating }),
    authenticated: user !== null,
    impersonating,
    timezonePreference,
    defaultTimezone: sources.defaultTimezone,
  };
}

export async function loadAdminPreferences(
  user: PreferenceUser | null,
  { defaultLocale, defaultTimezone }: Pick<PublicSettings, "defaultLocale" | "defaultTimezone">,
): Promise<AdminPreferences> {
  const preferences = resolveAdminPreferences(
    { ...getPreferenceSources(), defaultLocale, defaultTimezone },
    user,
  );
  return { ...preferences, messages: await loadAdminMessages(preferences.locale) };
}

export function setLocaleCookie(locale: Locale) {
  createCookieStorage(LOCALE_COOKIE).set(locale);
}

export function setTimezoneCookie(timezone: string, followsBrowser: boolean) {
  createCookieStorage(TIMEZONE_COOKIE).set(formatTimeZoneCookie(timezone, followsBrowser));
}

export function browserTimeZone(defaultTimezone: string): string {
  const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isTimeZone(detected) ? detected : defaultTimezone;
}
