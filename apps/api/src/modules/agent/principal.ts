import type { AgentAuthContext } from "@tenson/agent/server";
import { schema, type DatabaseTransaction } from "@tenson/db";
import { eq } from "drizzle-orm";

import type { ApiRuntime } from "../../lib/runtime";
import { activeApiKeyPermissions } from "../api-keys/service";

// Runs may survive Role and API Key changes. A fresh User snapshot alone
// would restore permissions deliberately removed from a Bearer credential.
export async function agentPrincipal(
  tx: DatabaseTransaction,
  runtime: Pick<ApiRuntime, "authzService">,
  identity: Pick<AgentAuthContext, "userId" | "apiKeyId" | "jobLogId">,
) {
  const { userId, apiKeyId } = identity;
  const snapshot = await runtime.authzService.getLockedSnapshot(tx, userId);
  if (!snapshot) return;
  if (identity.jobLogId !== undefined) {
    const [user] = await tx
      .select({ serviceAccount: schema.sysUsers.serviceAccount })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, userId));
    if (!user?.serviceAccount || snapshot.isSuperAdmin) return;
  }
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
