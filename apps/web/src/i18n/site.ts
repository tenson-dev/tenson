import { notFound, useLocation } from "@tanstack/react-router";

import { i18n, localeFromPath, prefix } from "./config";
import { messages } from "./messages";
import { ui } from "./ui";

// TanStack throws a routing signal here, but its return type does not narrow the caller.
export function assertFound<T>(value: T): asserts value is NonNullable<T> {
  if (value == null) notFound({ throw: true });
}

export function routeLocale(segment?: string) {
  if (!segment) return i18n.defaultLanguage;
  const locale = i18n.languages.find((code) => code === segment && code !== i18n.defaultLanguage);
  assertFound(locale);
  return locale;
}

export function useSite() {
  const locale = useLocation({ select: (location) => localeFromPath(location.pathname) });
  return { locale, base: prefix(locale), t: messages[locale], labels: ui[locale] };
}
