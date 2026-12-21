import type { AgentAuthContext } from "@tenson/agent/server";
import type { DatabaseTransaction } from "@tenson/db";

import type { ApiRuntime } from "../../lib/runtime";
import { activeApiKeyPermissions } from "../api-keys/service";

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
