export const appName = "TanStack Admin";
export const docsRoute = "/docs";
export const localAdminUrl =
  (import.meta.env.VITE_ADMIN_URL as string | undefined)?.trim() || "http://localhost:3000";
export const localApiReferenceUrl =
  (import.meta.env.VITE_API_REFERENCE_URL as string | undefined)?.trim() ||
  "http://localhost:3001/reference";
