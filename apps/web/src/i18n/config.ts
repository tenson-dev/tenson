import { defineI18n } from "fumadocs-core/i18n";

import { absoluteUrl, appName } from "../lib/shared";
import { messages } from "./messages";

export function normalizeBasePath(raw?: string): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || trimmed === "/") return "";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/u, "");
}

function readConfiguredBasePath(): string {
  const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
  const fromVite = viteEnv?.VITE_BASE_PATH;
  if (fromVite !== undefined) {
    return normalizeBasePath(fromVite);
  }
  if (typeof process !== "undefined" && process.env?.VITE_BASE_PATH !== undefined) {
    return normalizeBasePath(process.env.VITE_BASE_PATH);
  }
  return normalizeBasePath(viteEnv?.BASE_URL);
}

export const siteBasePath = readConfiguredBasePath();

export function withBasePath(path: string, basePath = siteBasePath): string {
  if (!path.startsWith("/") || !basePath) return path;
  return path === "/" ? `${basePath}/` : `${basePath}${path}`;
}

export function stripBasePath(pathname: string, basePath = siteBasePath): string {
  if (!basePath) return pathname;
  if (pathname === basePath) return "/";
  if (pathname.startsWith(`${basePath}/`)) return pathname.slice(basePath.length);
  return pathname;
}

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
  return absoluteUrl(withBasePath(prefix(locale) + path || "/"));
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
      href: canonicalUrl("en-US", path),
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
  const image = absoluteUrl(withBasePath(`/og/${options.locale}.png`));
  return [
    { property: "og:title", content: options.title },
    ...(options.description ? [{ property: "og:description", content: options.description }] : []),
    { property: "og:type", content: options.type ?? "website" },
    { property: "og:url", content: canonicalUrl(options.locale, options.path) },
    { property: "og:locale", content: options.locale.replace("-", "_") },
    { property: "og:site_name", content: appName },
    { property: "og:image", content: image },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { property: "og:image:alt", content: `${appName} — ${messages[options.locale].title}` },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: options.title },
    ...(options.description ? [{ name: "twitter:description", content: options.description }] : []),
    { name: "twitter:image", content: image },
  ];
}
