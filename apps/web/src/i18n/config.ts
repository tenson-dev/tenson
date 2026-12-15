import { defineI18n } from "fumadocs-core/i18n";

import { absoluteUrl, appName } from "../lib/shared";

export const i18n = defineI18n({
  languages: ["zh-CN", "en-US", "ja-JP"],
  defaultLanguage: "zh-CN",
  hideLocale: "default-locale",
  fallbackLanguage: null,
});

export type Locale = (typeof i18n.languages)[number];

export function prefix(locale: Locale) {
  return locale === i18n.defaultLanguage ? "" : `/${locale}`;
}

export function localeFromPath(pathname: string) {
  const segment = pathname.split("/")[1];
  return i18n.languages.find((locale) => locale === segment) ?? i18n.defaultLanguage;
}

export function canonicalUrl(locale: Locale, path: string): string {
  return absoluteUrl(prefix(locale) + path || "/");
}

export function canonicalLink(locale: Locale, path: string) {
  return {
    rel: "canonical",
    href: canonicalUrl(locale, path),
  };
}

export function alternates(path: string) {
  return [
    ...i18n.languages.map((locale) => ({
      rel: "alternate",
      hrefLang: locale,
      href: canonicalUrl(locale, path),
    })),
    {
      rel: "alternate",
      hrefLang: "x-default",
      href: canonicalUrl(i18n.defaultLanguage, path),
    },
  ];
}

export function openGraphMeta(options: {
  readonly title: string;
  readonly description?: string;
  readonly locale: Locale;
  readonly path: string;
  readonly type?: "website" | "article";
}) {
  return [
    { property: "og:title", content: options.title },
    ...(options.description ? [{ property: "og:description", content: options.description }] : []),
    { property: "og:type", content: options.type ?? "website" },
    { property: "og:url", content: canonicalUrl(options.locale, options.path) },
    { property: "og:locale", content: options.locale.replace("-", "_") },
    { property: "og:site_name", content: appName },
  ];
}
