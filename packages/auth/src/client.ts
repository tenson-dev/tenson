import { inferAdditionalFields, usernameClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

import type { AuthInstance } from "./server";

export function createAdminAuthClient(baseURL?: string) {
  return createAuthClient({
    ...(baseURL ? { baseURL } : {}),
    fetchOptions: {
      credentials: "include",
    },
    plugins: [usernameClient(), inferAdditionalFields<AuthInstance>()],
  });
}

export type AdminAuthClient = ReturnType<typeof createAdminAuthClient>;
export type AuthSession = AuthInstance["$Infer"]["Session"];
export type AuthUser = AuthSession["user"];
