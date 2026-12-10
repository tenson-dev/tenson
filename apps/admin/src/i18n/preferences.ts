import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { createCookieStorage } from "@ui-sdk/core";
import {
  DEFAULT_TIMEZONE,
  formatTimeZoneCookie,
  isLocale,
  isTimeZone,
  LOCALE_COOKIE,
  type Locale,
  type RegionalPreferences,
  type RegionalPreferenceSources,
  readTimeZoneCookie,
  resolveRegionalPreferences,
  TIMEZONE_COOKIE,
} from "@workspace/shared/i18n";

import type { AdminBootstrap } from "../lib/auth-bootstrap";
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

function validDefaultTimeZone(value?: string): string {
  return isTimeZone(value) ? value : DEFAULT_TIMEZONE;
}

const getPreferenceSources = createIsomorphicFn()
  .server(() => ({
    ...readPreferenceCookies(getRequestHeader("cookie")),
    browserAcceptLanguage: getRequestHeader("accept-language"),
    timezoneHeader: getRequestHeader("x-timezone"),
    defaultTimezone: validDefaultTimeZone(process.env.APP_DEFAULT_TIMEZONE),
  }))
  .client(() => ({
    ...readPreferenceCookies(),
    browserAcceptLanguage: navigator.languages.join(","),
    defaultTimezone: validDefaultTimeZone(document.documentElement.dataset.defaultTimezone),
  }));

type AdminPreferenceSources = RegionalPreferenceSources & { defaultTimezone: string };

export function resolveAdminPreferences(
  sources: AdminPreferenceSources,
  user: PreferenceUser | null,
) {
  const impersonating = Boolean(user?.impersonatedBy);
  const cookieTimezone = readTimeZoneCookie(sources.timezoneCookie);
  const timezonePreference = cookieTimezone
    ? cookieTimezone.followsBrowser
      ? null
      : cookieTimezone.timezone
    : impersonating
      ? null
      : (user?.timezone ?? null);

  return {
    ...resolveRegionalPreferences({ ...sources, user, impersonating }),
    authenticated: user !== null,
    impersonating,
    timezonePreference,
    defaultTimezone: sources.defaultTimezone,
  };
}

export async function loadAdminPreferences(user: PreferenceUser | null): Promise<AdminPreferences> {
  const preferences = resolveAdminPreferences(getPreferenceSources(), user);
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

export function getBrowserApiHeaders(): Record<string, string> {
  if (typeof document === "undefined") return {};

  // The document holds the SSR choice through hydration while its preferences are mirrored to cookies.
  const { localeCookie, timezoneCookie } = readPreferenceCookies();
  const { lang, dataset } = document.documentElement;
  const locale = isLocale(localeCookie) ? localeCookie : lang;
  const timezone = readTimeZoneCookie(timezoneCookie)?.timezone ?? dataset.timezone;
  const headers: Record<string, string> = {};
  if (isLocale(locale)) headers["accept-language"] = locale;
  if (isTimeZone(timezone)) headers["x-timezone"] = timezone;
  return headers;
}
