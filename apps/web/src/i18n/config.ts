import { defineI18n } from "fumadocs-core/i18n";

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

export function alternates(path: string) {
  return i18n.languages.map((locale) => ({
    rel: "alternate",
    hrefLang: locale,
    href: prefix(locale) + path || "/",
  }));
}
