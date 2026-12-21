import { redactChatText } from "@tenson/agent/server";
import { AGENT_JOB_EVENT, type AgentJobPayload, PERMISSIONS } from "@tenson/shared";
import { defaultTimezoneSetting } from "@tenson/shared/settings";

import { createApiTranslator } from "../../lib/i18n";
import type { MailNotificationAdapter } from "../../lib/mail";
import { logger } from "../../lib/observability";
import { deliveryRecipients } from "../jobs/agent-access";
import type { JobHandlerContext } from "../jobs/registry";
import { createNoticeService } from "../notices/service";
import { createDefinitionRuntime, type AgentConfig, type AgentServices } from "./chat";
import { resolveAgent } from "./definitions/access";
import { agentPrincipal } from "./principal";

export async function executeAgentJob(
  runtime: AgentServices,
  config: AgentConfig | undefined,
  mailer: MailNotificationAdapter | undefined,
  payload: AgentJobPayload,
  ctx: JobHandlerContext,
) {
  const { signal, locale, db, logId } = ctx;
  const t = createApiTranslator(locale);
  const userId = payload.serviceAccountId;
  const actor = await db.transaction((tx) =>
    agentPrincipal(tx, runtime, { userId, jobLogId: logId }),
  );
  if (!actor?.permissions.includes(PERMISSIONS.AGENT_CHAT))
    throw new Error(t("validation.agentJobAccount"));
  if (!config) throw new Error(t("jobLogs.agentFailed"));
  const definition = await resolveAgent(db, actor, payload.agentSlug);
  const target = payload.delivery?.notice;
  const agent = createDefinitionRuntime(runtime, config, actor, definition, {
    recipientIds: target?.enabled ? target.recipientUserIds : undefined,
  });
  const preferences = { locale, timezone: await runtime.settings.get(defaultTimezoneSetting) };
  const result = await agent.runJob(
    { prompt: payload.prompt, jobLogId: logId, signal },
    { ...actor, requestedAt: Date.now(), preferences },
  );
  signal.throwIfAborted();
  if ("rejected" in result) {
    throw new Error(
      t(
        result.rejected === 402 || result.rejected === 429
          ? "jobLogs.agentQuota"
          : "jobLogs.agentFailed",
      ),
    );
  }
  if (result.status === "interrupted") return { summary: t("jobLogs.agentPending") };
  if (result.status !== "completed") throw new Error(t("jobLogs.agentFailed"));
  const summary = result.summary || t("jobLogs.agentCompleted");
  const { notice, email, webhook } = payload.delivery ?? {};
  if (!notice?.enabled && !email?.enabled && !webhook?.enabled) return { summary };
  const { runId, threadId } = result;
  return {
    summary,
    async deliver(signal: AbortSignal) {
      const warnings: string[] = [];
      async function sendChannel(warning: string, send: () => Promise<void>) {
        try {
          signal.throwIfAborted();
          await send();
        } catch {
          logger.warn({ logId, runId }, warning);
          warnings.push(warning);
        }
      }
      async function recipients(ids: string[] | undefined) {
        const unique = [...new Set(ids)];
        const active = await deliveryRecipients(db, unique);
        if (active.length !== unique.length) throw new Error("Invalid recipients");
        signal.throwIfAborted();
        return active;
      }
      if (notice?.enabled)
        await sendChannel(t("jobLogs.agentNoticeFailed"), async () => {
          const users = await recipients(notice.recipientUserIds);
          await createNoticeService(db, runtime.eventHub).publishToUsers(
            userId,
            users.map((u) => u.id),
            redactChatText(notice.title ?? ctx.jobName),
            summary,
          );
        });
      if (webhook?.enabled)
        await sendChannel(t("jobLogs.agentWebhookFailed"), async () => {
          const sent = await runtime.webhooksModule.dispatch(AGENT_JOB_EVENT, {
            jobId: ctx.jobId,
            jobLogId: logId,
            runId,
            threadId,
            agentSlug: payload.agentSlug,
            summary,
          });
          if (!sent) throw new Error("Webhook dispatch failed");
        });
      if (email?.enabled) {
        if (!mailer || mailer.degraded) {
          const warning = t("jobLogs.agentEmailUnavailable");
          logger.warn({ logId }, warning);
          warnings.push(warning);
        } else
          await sendChannel(t("jobLogs.agentEmailFailed"), async () => {
            const users = await recipients(email.recipientUserIds);
            // Separate envelopes keep the recipient list private.
            let failed = false;
            for (const user of users) {
              signal.throwIfAborted();
              const sent = await mailer.sendMail(
                {
                  to: [user.email],
                  subject: redactChatText(email.subject ?? ctx.jobName),
                  text: summary,
                  sensitiveContent: true,
                },
                signal,
              );
              if (!sent.delivered) failed = true;
            }
            if (failed) throw new Error("Email delivery failed");
          });
      }
      return warnings;
    },
  };
}
