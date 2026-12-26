import type { AgentAuthContext } from "@tenson/agent/server";
import type { DatabaseTransaction } from "@tenson/db";
import type { PermissionCode } from "@tenson/shared";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { activeApiKeyPermissions } from "../../api-keys/service";

// Runs may survive Role and API Key changes. A fresh User snapshot alone
// would restore permissions deliberately removed from a Bearer credential.
export async function agentPrincipal(
  tx: DatabaseTransaction,
  runtime: Pick<ApiRuntime, "authzService">,
  identity: Pick<AgentAuthContext, "userId" | "apiKeyId" | "automationId">,
) {
  const { userId, apiKeyId } = identity;
  const snapshot = await runtime.authzService.getLockedSnapshot(
    tx,
    userId,
    identity.automationId === undefined ? undefined : { personalAutomation: true },
  );
  if (!snapshot) return;
  let actor = snapshot;
  if (apiKeyId) {
    const permissions = await activeApiKeyPermissions(tx, userId, apiKeyId);
    if (!permissions) return;
    actor = {
      ...snapshot,
      isSuperAdmin: false,
      permissions: snapshot.permissions.filter((code) => permissions.includes(code)),
    };
  }
  return actor;
}

export async function requireToolPrincipal(
  runtime: Pick<ApiRuntime, "db" | "authzService">,
  auth: AgentAuthContext,
  permission: PermissionCode,
  options?: { allowApiKey?: boolean; allowInAutomation?: boolean },
) {
  const allowApiKey = options?.allowApiKey ?? true;
  const allowInAutomation = options?.allowInAutomation ?? true;
  if (
    auth.impersonatedBy ||
    !auth.permissions.includes(permission) ||
    (!allowApiKey && auth.apiKeyId) ||
    (!allowInAutomation && auth.automationId !== undefined)
  ) {
    throw DomainError.forbidden("errors.forbidden");
  }
  const snapshot = await runtime.db.transaction((tx) => agentPrincipal(tx, runtime, auth));
  if (!snapshot || !snapshot.permissions.includes(permission)) {
    throw DomainError.forbidden("errors.forbidden");
  }
  // A fresh Authorization Snapshot must not widen the API Key's Permission subset.
  return auth.apiKeyId
    ? {
        ...snapshot,
        isSuperAdmin: false,
        permissions: snapshot.permissions.filter((code) => auth.permissions.includes(code)),
      }
    : snapshot;
}
