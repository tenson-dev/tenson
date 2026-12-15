const viteEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
const processEnv = typeof process !== "undefined" ? process.env : undefined;

function readWebEnv(key: string): string | undefined {
  return (viteEnv?.[key] ?? processEnv?.[key])?.trim() || undefined;
}

export const appName = "TanStack Admin";
export const docsRoute = "/docs";
export const siteUrl = (readWebEnv("VITE_SITE_URL") || "https://tanstack-admin.dev").replace(
  /\/+$/,
  "",
);
export const localAdminUrl = readWebEnv("VITE_ADMIN_URL") || "http://localhost:3000";
export const localApiReferenceUrl =
  readWebEnv("VITE_API_REFERENCE_URL") || "http://localhost:3001/reference";

export function absoluteUrl(pathname: string): string {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return `${siteUrl}${normalized}`;
}
