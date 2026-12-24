const viteEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
const processEnv = typeof process !== "undefined" ? process.env : undefined;

function readWebEnv(key: string): string | undefined {
  return (viteEnv?.[key] ?? processEnv?.[key])?.trim() || undefined;
}

export const appName = "Tenson";
export const docsRoute = "/docs";
export const siteUrl = (readWebEnv("VITE_SITE_URL") || "https://tenson.dev").replace(/\/+$/, "");
export const repositoryUrl = "https://github.com/tenson-dev/tenson";
export const adminUrl = readWebEnv("VITE_ADMIN_URL");
export const apiReferenceUrl = readWebEnv("VITE_API_REFERENCE_URL");

export function absoluteUrl(pathname: string): string {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return `${siteUrl}${normalized}`;
}
