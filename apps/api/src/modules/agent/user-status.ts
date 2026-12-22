import {
  type AgentAuthContext,
  type AgentProfile,
  defineAgentTool,
  defineFormInterrupt,
  redactChatText,
} from "@tenson/agent/server";
import { schema, USER_DATA_SCOPE_COLS, withDataScope } from "@tenson/db";
import { PERMISSIONS, userStatusForm, userStatusProposal } from "@tenson/shared";
import { eq, isNull, or } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import { runWithAuditContext } from "../../middlewares/audit";
import { verifyTargetUserGovernable } from "../authz/service";
import { createUserCreation } from "../users/creation";
import { createUserService } from "../users/service";
import type { AgentServices } from "./chat";
import { agentPrincipal } from "./principal";

const form = defineFormInterrupt(userStatusForm);
const permission = PERMISSIONS.SYSTEM_USER_UPDATE;
const users = schema.sysUsers;
const status = z.object({ id: z.string(), banned: z.boolean(), banReason: z.string().nullable() });

function auditStatus(value: unknown) {
  const parsed = status.safeParse(value);
  if (!parsed.success) return;
  const row = parsed.data;
  return { ...row, banReason: row.banReason && redactChatText(row.banReason) };
}

export function userStatusTools(runtime: AgentServices) {
  const { db, authzService, fieldCryptoKeyRing } = runtime;
  async function actor(auth: AgentAuthContext) {
    const snapshot = await db.transaction((tx) => agentPrincipal(tx, runtime, auth));
    if (
      !snapshot ||
      !snapshot.permissions.includes(permission) ||
      !auth.permissions.includes(permission) ||
      auth.impersonatedBy
    )
      throw DomainError.forbidden("errors.forbidden");
    // A fresh Authorization Snapshot must not widen the API Key's Permission subset.
    return auth.apiKeyId
      ? {
          ...snapshot,
          isSuperAdmin: false,
          permissions: snapshot.permissions.filter((code) => auth.permissions.includes(code)),
        }
      : snapshot;
  }
  const lookup = defineAgentTool({
    name: "requestUserStatus",
    description:
      "Find a User by exact name or username and ask which User and action to review. Never guess a status.",
    permission,
    riskLevel: "read",
    inputSchema: z.strictObject({ name: z.string().trim().min(1).max(128) }),
  }).server(async ({ name }, { context }) => {
    const snapshot = await actor(context);
    const matches = await db
      .select({ id: users.id, username: users.username, name: users.name, banned: users.banned })
      .from(users)
      .where(
        withDataScope(
          USER_DATA_SCOPE_COLS,
          snapshot,
          isNull(users.deletedAt),
          or(eq(users.name, name), eq(users.username, name)),
        ),
      )
      .orderBy(users.id)
      .limit(10);
    for (const match of matches) context.observeUser?.(match.id);
    return { users: matches };
  });
  const scope = {
    definition: form,
    toolName: lookup.tool.name,
    request(key, result) {
      const payload = userStatusForm.payloadSchema.safeParse(result);
      if (payload.success)
        return form.interrupt({
          key,
          reason: "user_status",
          message: "User status",
          payload: payload.data,
        });
    },
    accepts(payload, response) {
      const selected = userStatusForm.responseSchema.safeParse(response);
      return (
        selected.success &&
        userStatusForm.payloadSchema.parse(payload).users.some(({ id }) => id === selected.data.id)
      );
    },
  } satisfies NonNullable<AgentProfile["forms"]>[number];
  const change = defineAgentTool({
    ...userStatusProposal,
    permission,
    riskLevel: "write",
    auditAction: "system:user:status",
    async authorizeApproval(auth, args, original) {
      const target = userStatusProposal.inputSchema.parse(args);
      const proposed = userStatusProposal.inputSchema.parse(original);
      if (target.id !== proposed.id || target.username !== proposed.username) return false;
      try {
        const verified = await verifyTargetUserGovernable(db, target.id, await actor(auth));
        return (
          verified.username === target.username && !(target.banned && target.id === auth.userId)
        );
      } catch (error) {
        if (error instanceof DomainError) return false;
        throw error;
      }
    },
  }).server(async ({ id, banned, banReason }, { context, toolCallId }) => {
    context.observeUser?.(id);
    const snapshot = await actor(context);
    // Suspending a User must revoke their Sessions even when an approval resumes in the Worker.
    if (!runtime.sessionGovernance) throw DomainError.forbidden("errors.forbidden");
    const service = createUserService(
      db,
      authzService,
      runtime.sessionGovernance,
      fieldCryptoKeyRing,
      runtime.settings,
      createUserCreation(authzService, fieldCryptoKeyRing),
    );
    const { result } = await runWithAuditContext(
      () => service.updateStatus({ id, banned, banReason }, snapshot),
      ({ before, after }) =>
        context.recordCommitted?.(toolCallId!, {
          before: auditStatus(before),
          after: auditStatus(after),
        }),
    );
    await runtime.webhooksModule.dispatch("user.status_changed", {
      id,
      username: result.username,
      banned: result.banned,
    });
    return { id, banned: result.banned };
  });
  return { tools: [lookup, change], forms: [scope] };
}
