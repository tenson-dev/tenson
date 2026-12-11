export const SUPPORTED_LOCALES = ["zh-CN", "en-US", "ja-JP"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE = "zh-CN" satisfies Locale;
export const DEFAULT_TIMEZONE = "Asia/Shanghai";

export const ENTITY_TRANSLATION_LOCALES = SUPPORTED_LOCALES.filter(
  (locale) => locale !== DEFAULT_LOCALE,
);
export type EntityTranslationLocale = (typeof ENTITY_TRANSLATION_LOCALES)[number];

export const LOCALE_COOKIE = "admin-locale";
export const TIMEZONE_COOKIE = "admin-timezone";

export interface RegionalPreferences {
  locale: Locale;
  timezone: string;
}

export const DEFAULT_REGIONAL_PREFERENCES = {
  locale: DEFAULT_LOCALE,
  timezone: DEFAULT_TIMEZONE,
} satisfies RegionalPreferences;

export interface StoredRegionalPreferences {
  locale: Locale | null;
  timezone: string | null;
}

export interface RegionalPreferenceSources {
  acceptLanguage?: string | null;
  timezoneHeader?: string | null;
  localeCookie?: string | null;
  timezoneCookie?: string | null;
  user?: StoredRegionalPreferences | null;
  impersonating?: boolean;
  browserAcceptLanguage?: string | null;
  defaultLocale?: Locale;
  defaultTimezone?: string;
}

const LOCALES_BY_LANGUAGE: Record<string, Locale> = {
  zh: "zh-CN",
  en: "en-US",
  ja: "ja-JP",
};
const LOCALE_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && LOCALE_SET.has(value);
}

/** Return the highest-weight supported BCP 47 language range, preserving header order on ties. */
export function matchLocale(acceptLanguage: string | null | undefined): Locale | undefined {
  let best: Locale | undefined;
  let bestWeight = 0;
  for (const range of acceptLanguage?.split(",") ?? []) {
    const match = /^\s*([^;\s]+)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(
      range,
    );
    if (!match) continue;
    const weight = match[2] === undefined ? 1 : Number(match[2]);
    if (weight <= bestWeight) continue;
    try {
      const { language } = new Intl.Locale(match[1]!);
      if (Object.hasOwn(LOCALES_BY_LANGUAGE, language)) {
        best = LOCALES_BY_LANGUAGE[language];
        bestWeight = weight;
      }
    } catch {
      continue;
    }
  }
  return best;
}

export function resolveLocale(acceptLanguage?: string | null): Locale {
  return matchLocale(acceptLanguage) ?? DEFAULT_LOCALE;
}

export const SUPPORTED_TIME_ZONES: readonly string[] = [
  "UTC",
  ...Intl.supportedValuesOf("timeZone"),
];
const TIME_ZONE_SET = new Set(SUPPORTED_TIME_ZONES);

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z]/.test(value)) return false;
  if (TIME_ZONE_SET.has(value)) return true;

  // Browsers may return an IANA link such as Asia/Calcutta that is absent from the primary ID list.
  try {
    new Intl.DateTimeFormat(DEFAULT_LOCALE, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const BROWSER_TIME_ZONE_PREFIX = "browser:";

export function readTimeZoneCookie(value?: string | null) {
  const followsBrowser = value?.startsWith(BROWSER_TIME_ZONE_PREFIX) === true;
  const timezone = followsBrowser ? value?.slice(BROWSER_TIME_ZONE_PREFIX.length) : value;
  return isTimeZone(timezone) ? { timezone, followsBrowser } : undefined;
}

export function formatTimeZoneCookie(timezone: string, followsBrowser: boolean): string {
  // Retain the selection mode alongside the SSR Time Zone in the same Cookie.
  return followsBrowser ? BROWSER_TIME_ZONE_PREFIX + timezone : timezone;
}

export function resolveFixedTimeZone(
  cookie: ReturnType<typeof readTimeZoneCookie>,
  storedTimezone?: string | null,
): string | null {
  // A device observation made before sign-in cannot replace a User's saved fixed Time Zone.
  if (cookie && !cookie.followsBrowser) return cookie.timezone;
  return isTimeZone(storedTimezone) ? storedTimezone : null;
}

export function resolveRegionalPreferences({
  acceptLanguage,
  timezoneHeader,
  localeCookie,
  timezoneCookie,
  user,
  impersonating,
  browserAcceptLanguage,
  defaultLocale = DEFAULT_LOCALE,
  defaultTimezone = DEFAULT_TIMEZONE,
}: RegionalPreferenceSources): RegionalPreferences {
  const stored = impersonating ? null : user;
  const timezone = readTimeZoneCookie(timezoneCookie);
  return {
    locale:
      matchLocale(acceptLanguage) ??
      (isLocale(localeCookie) ? localeCookie : undefined) ??
      stored?.locale ??
      matchLocale(browserAcceptLanguage) ??
      defaultLocale,
    timezone:
      (isTimeZone(timezoneHeader) ? timezoneHeader : undefined) ??
      resolveFixedTimeZone(timezone, stored?.timezone) ??
      timezone?.timezone ??
      defaultTimezone,
  };
}

export interface MessageCatalog {
  [key: string]: string | MessageCatalog;
}

export type LocalizedCatalogs<Messages extends MessageCatalog> = Record<Locale, Messages>;
