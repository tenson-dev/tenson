import { schema, USER_DATA_SCOPE_COLS, withDataScope, type DbSelectable } from "@tenson/db";
import { type AgentJobPayload, type AuthzSnapshot, PERMISSIONS } from "@tenson/shared";
import { and, eq, inArray, isNull } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { visibleTo } from "../agent/definitions/access";
import { listGovernableServiceAccounts, verifyTargetUserGovernable } from "../authz/service";

const { sysUsers: users, agentDefinitions: definitions } = schema;
const activeRecipient = and(
  isNull(users.deletedAt),
  eq(users.banned, false),
  eq(users.serviceAccount, false),
);

export async function agentJobOptions(db: DbSelectable, actor: AuthzSnapshot) {
  const [definitionsForActor, accounts, recipients] = await Promise.all([
    db
      .select({
        slug: definitions.slug,
        name: definitions.name,
        allowedRoleIds: definitions.allowedRoleIds,
      })
      .from(definitions)
      .where(visibleTo(actor))
      .orderBy(definitions.name),
    listGovernableServiceAccounts(db, actor),
    db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(withDataScope(USER_DATA_SCOPE_COLS, actor, activeRecipient))
      .orderBy(users.name, users.id),
  ]);
  const serviceAccounts = accounts.flatMap(({ id, name, snapshot }) => {
    if (!snapshot.permissions.includes(PERMISSIONS.AGENT_CHAT)) return [];
    const agentSlugs = definitionsForActor
      .filter(
        ({ allowedRoleIds }) =>
          !allowedRoleIds.length || allowedRoleIds.some((role) => snapshot.roleIds.includes(role)),
      )
      .map((d) => d.slug);
    return agentSlugs.length ? [{ id, name, agentSlugs }] : [];
  });
  return {
    agents: definitionsForActor.map(({ slug, name }) => ({ slug, name })),
    serviceAccounts,
    recipients,
  };
}

function canRunAgent(
  account: { serviceAccount: boolean; banned: boolean },
  snapshot: AuthzSnapshot,
) {
  return (
    account.serviceAccount &&
    !account.banned &&
    !snapshot.isSuperAdmin &&
    snapshot.permissions.includes(PERMISSIONS.AGENT_CHAT)
  );
}

export async function authorizeAgentJob(
  db: DbSelectable,
  actor: AuthzSnapshot | undefined,
  payload: AgentJobPayload,
  lock = false,
) {
  if (!actor) throw DomainError.forbidden("errors.forbidden");
  const account = await verifyTargetUserGovernable(db, payload.serviceAccountId, actor, { lock });
  if (!canRunAgent(account, account.snapshot))
    throw DomainError.forbidden("validation.agentJobAccount");
  const [definition] = await db
    .select({ slug: definitions.slug })
    .from(definitions)
    .where(
      and(eq(definitions.slug, payload.agentSlug), visibleTo(actor), visibleTo(account.snapshot)),
    );
  if (!definition) throw DomainError.forbidden("validation.agentJobSlug");
  const { notice, email } = payload.delivery ?? {};
  const ids = [
    ...new Set([notice, email].flatMap((c) => (c?.enabled ? (c.recipientUserIds ?? []) : []))),
  ];
  if (ids.length) {
    const recipients = await db
      .select({ id: users.id })
      .from(users)
      .where(withDataScope(USER_DATA_SCOPE_COLS, actor, activeRecipient, inArray(users.id, ids)));
    if (recipients.length !== ids.length)
      throw DomainError.forbidden("validation.agentJobRecipients");
  }
}

export function deliveryRecipients(db: DbSelectable, ids: string[]) {
  return db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(activeRecipient, inArray(users.id, ids)));
}
