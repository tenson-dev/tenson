import { defineI18n } from "fumadocs-core/i18n";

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
  if (path === basePath || path.startsWith(`${basePath}/`)) return path;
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
  const normalized = stripBasePath(pathname);
  const segment = normalized.split("/")[1];
  return i18n.languages.find((locale) => locale === segment) ?? i18n.defaultLanguage;
}

export function alternates(path: string) {
  return i18n.languages.map((locale) => ({
    rel: "alternate",
    hrefLang: locale,
    href: withBasePath(prefix(locale) + path || "/"),
  }));
}
