import { redactChatText, validateWriteApproval, ResumeError } from "@tenson/agent/server";
import { schema, withDataScope } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";

import {
  createApiTranslator,
  createApiFormatter,
  getSystemRegionalPreferences,
} from "../../../lib/i18n";
import type { MailNotificationAdapter } from "../../../lib/mail";
import { logger } from "../../../lib/observability";
import { withUserSnapshots } from "../../authz/service";
import { createNoticeService } from "../../notices/service";
import type { AgentConfig, AgentServices } from "../chat";
import { redactArguments } from "../runs/service";
import { withApprovalTool } from "./decision";
import { approvalRows } from "./service";

const {
  agentInterrupts: interrupts,
  sysUsers: usersTable,
  sysDepartments: departments,
  agentThreads: threads,
} = schema;
export type NotifyJob = { id: string; recipientIds?: string[] };

export async function notifyApproval(
  runtime: AgentServices,
  config: AgentConfig,
  { id, recipientIds }: NotifyJob,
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
  const ids = row.jobLogId ? recipientIds : [row.userId];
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
        eq(departments.status, "active"),
        isNull(usersTable.deletedAt),
        eq(usersTable.banned, false),
        eq(usersTable.serviceAccount, false),
        ids ? inArray(usersTable.id, ids) : undefined,
      ),
    );
  const candidates = (await withUserSnapshots(db, users)).filter(({ snapshot }) =>
    snapshot.permissions.includes(PERMISSIONS.AGENT_RUN_LIST),
  );
  if (!candidates.length) return;
  // Look up the owner's live tool once, even when a Scheduled Job has many possible approvers.
  const recipients = await withApprovalTool(runtime, row, config.mcpAllowedHosts, async (entry) => {
    const permitted = candidates.filter(({ snapshot }) =>
      [entry.permission, ...(entry.additionalPermissions ?? [])].every((code) =>
        snapshot.permissions.includes(code),
      ),
    );
    if (!permitted.length) return [];
    const visible = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .innerJoin(threads, eq(threads.id, row.interrupt.threadId))
      .where(
        or(
          ...permitted.map(({ id, snapshot }) =>
            withDataScope(
              { deptId: threads.deptId, createdBy: threads.userId },
              snapshot,
              eq(usersTable.id, id),
            ),
          ),
        ),
      );
    const ids = new Set(visible.map((user) => user.id));
    const recipients = [];
    for (const user of permitted) {
      if (!ids.has(user.id)) continue;
      signal.throwIfAborted();
      try {
        await validateWriteApproval(entry, user.snapshot, row.interrupt.originalArgs);
      } catch (error) {
        if (error instanceof ResumeError && error.status === 403) continue;
        throw error;
      }
      recipients.push(user);
    }
    return recipients;
  });
  if (!recipients.length) return;
  const preferences = await getSystemRegionalPreferences(runtime.settings);
  const t = createApiTranslator(preferences.locale);
  const title = t("jobLogs.approvalTitle", {
    tool: redactChatText(row.interrupt.toolName!).slice(0, 120),
  });
  const text = t("jobLogs.approvalBody", {
    args: JSON.stringify(redactArguments(row.interrupt.originalArgs)).slice(0, 240),
    time: createApiFormatter(preferences).dateTime(row.interrupt.expiresAt!, {
      dateStyle: "medium",
      timeStyle: "long",
    }),
    link: "/agent/runs?view=approvals&interruptId=" + encodeURIComponent(id),
  });
  // Commit the marker with the private Notice. A retry after SSE or mail failure cannot publish twice.
  const sent = await createNoticeService(db, runtime.eventHub).publishToUsers(
    row.userId,
    recipients.map((x) => x.id),
    title,
    text,
    async (tx) => {
      const claimed = await tx
        .update(interrupts)
        .set({ notifiedAt: new Date() })
        .where(pending)
        .returning({ id: interrupts.interruptId });
      return claimed.length === 1;
    },
  );
  if (!sent) return;
  if (!mailer || mailer.degraded) {
    logger.warn({ scope: "agent:approvals", id }, t("jobLogs.agentEmailUnavailable"));
    return;
  }
  for (const { email } of recipients) {
    signal.throwIfAborted();
    const result = await mailer
      .sendMail({ to: [email], subject: title, text, sensitiveContent: true }, signal)
      .catch(() => null);
    if (!result?.delivered)
      logger.warn({ scope: "agent:approvals", id }, t("jobLogs.agentEmailFailed"));
  }
}
