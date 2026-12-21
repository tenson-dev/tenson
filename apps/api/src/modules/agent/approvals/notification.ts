import { redactChatText } from "@tenson/agent/server";
import { schema, withDataScope } from "@tenson/db";
import { PERMISSIONS, REALTIME_EVENT_TYPES } from "@tenson/shared";
import { and, eq, gt, isNull, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import {
  createApiTranslator,
  createApiFormatter,
  getSystemRegionalPreferences,
} from "../../../lib/i18n";
import type { MailNotificationAdapter } from "../../../lib/mail";
import { logger } from "../../../lib/observability";
import { withUserSnapshots } from "../../authz/service";
import type { AgentConfig, AgentServices } from "../chat";
import { assertApprovalTool } from "./decision";
import { approvalRows } from "./service";

const {
  agentInterrupts: interrupts,
  sysUsers: usersTable,
  sysDepartments: departments,
  agentThreads: threads,
} = schema;
export type NotifyJob = { id: string };

export async function notifyApproval(
  runtime: AgentServices,
  config: AgentConfig,
  { id }: NotifyJob,
  mailer: MailNotificationAdapter | undefined,
  signal: AbortSignal,
) {
  const { db } = runtime;
  const pending = and(
    eq(interrupts.interruptId, id),
    eq(interrupts.kind, "tool-approval"),
    isNull(interrupts.notifiedAt),
    isNull(interrupts.decidedAt),
    eq(interrupts.status, "pending"),
    gt(interrupts.expiresAt, sql`clock_timestamp()`),
  );
  const [row] = await approvalRows(db).where(pending);
  if (!row) return;
  // Pending approvals belong in the live bell track (SSE + /pending-mine), never as stale Notice rows.
  if (row.automation) {
    if (row.rule?.userId !== row.userId) return;
    const claimed = await db
      .update(interrupts)
      .set({ notifiedAt: new Date() })
      .where(pending)
      .returning({ id: interrupts.interruptId });
    if (claimed.length !== 1) return;
    await runtime.eventHub?.publishToUser(row.userId, {
      type: REALTIME_EVENT_TYPES.APPROVAL_CHANGED,
      payload: {},
    });
    return;
  }
  const users = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      deptId: usersTable.deptId,
      deptName: departments.name,
      deptPath: departments.path,
    })
    .from(usersTable)
    .innerJoin(departments, eq(usersTable.deptId, departments.id))
    .where(
      and(
        eq(usersTable.id, row.userId),
        eq(departments.status, "active"),
        isNull(usersTable.deletedAt),
        eq(usersTable.banned, false),
        eq(usersTable.serviceAccount, false),
      ),
    );
  const [owner] = await withUserSnapshots(db, users);
  if (!owner?.snapshot.permissions.includes(PERMISSIONS.AGENT_RUN_LIST)) return;
  if (
    !(await db.$count(
      threads,
      withDataScope(
        { deptId: threads.deptId, createdBy: threads.userId },
        owner.snapshot,
        eq(threads.id, row.interrupt.threadId),
      ),
    ))
  )
    return;
  signal.throwIfAborted();
  try {
    await assertApprovalTool(runtime, row, config.mcpAllowedHosts);
  } catch (error) {
    if (error instanceof DomainError && error.status === 403) return;
    throw error;
  }
  const claimed = await db
    .update(interrupts)
    .set({ notifiedAt: new Date() })
    .where(pending)
    .returning({ id: interrupts.interruptId });
  if (claimed.length !== 1) return;
  await runtime.eventHub?.publishToUser(row.userId, {
    type: REALTIME_EVENT_TYPES.APPROVAL_CHANGED,
    payload: {},
  });
  const preferences = await getSystemRegionalPreferences(runtime.settings);
  const t = createApiTranslator(preferences.locale);
  if (!mailer || mailer.degraded) {
    logger.warn({ scope: "agent:approvals", id }, t("automations.agentEmailUnavailable"));
    return;
  }
  const tool = redactChatText(row.interrupt.toolName!).slice(0, 120);
  const title = t("automations.approvalTitle", { tool });
  const text = t("automations.approvalBody", {
    tool,
    time: createApiFormatter(preferences).dateTime(row.interrupt.expiresAt!, {
      dateStyle: "medium",
      timeStyle: "long",
    }),
    link: "/agent/runs?view=approvals&interruptId=" + encodeURIComponent(id),
  });
  signal.throwIfAborted();
  const result = await mailer
    .sendMail({ to: [owner.email], subject: title, text, sensitiveContent: true }, signal)
    .catch(() => null);
  if (!result?.delivered)
    logger.warn({ scope: "agent:approvals", id }, t("automations.agentEmailFailed"));
}
