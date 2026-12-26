import { defineAgentTool, type AgentAuthContext } from "@tenson/agent/server";
import {
  agentAutomationSchema,
  automationToolResultMetadataSchema,
  createMyAutomationProposal,
  PERMISSIONS,
  type PermissionCode,
  updateMyAutomationStatusProposal,
} from "@tenson/shared";
import { z } from "zod";

import { computeNextRunAt } from "../../../lib/infra/cron";
import { runWithAuditContext } from "../../../middlewares/audit";
import type { AgentServices } from "../chat/runtime";
import { requireToolPrincipal } from "../policy/principal";
import { loadAgentAutomationPolicy } from "../policy/settings";
import { authorizeAutomation } from "./access";
import { createAutomationService, normalizeAutomationCron } from "./service";

export function automationTools(runtime: AgentServices) {
  const service = () => createAutomationService(runtime);
  const actor = (auth: AgentAuthContext, permission: PermissionCode) =>
    requireToolPrincipal(runtime, auth, permission, {
      allowApiKey: false,
      allowInAutomation: permission === PERMISSIONS.AGENT_AUTOMATION_LIST,
    });
  const list = defineAgentTool({
    name: "listMyAutomations",
    description:
      "List my personal automations, schedules and identifiers before proposing a status change.",
    riskLevel: "read",
    permission: PERMISSIONS.AGENT_AUTOMATION_LIST,
    inputSchema: z.strictObject({
      keyword: z.string().max(100).optional(),
      page: z.int().positive().default(1),
    }),
  }).server(async (input, { context }) => {
    const result = await service().list(await actor(context, PERMISSIONS.AGENT_AUTOMATION_LIST), {
      ...input,
      page: input.page ?? 1,
      pageSize: 30,
    });
    return {
      ...result,
      items: result.items.map(
        ({
          id,
          name,
          status,
          agentSlug,
          triggerType,
          cronExpression,
          runAt,
          timezone,
          nextRunAt,
        }) => ({
          automationId: id,
          automationName: name,
          status,
          agentSlug,
          triggerType,
          cronExpression,
          runAt,
          timezone,
          nextRunAt,
        }),
      ),
    };
  });
  const create = defineAgentTool({
    ...createMyAutomationProposal,
    riskLevel: "write",
    modes: ["chat"],
    permission: PERMISSIONS.AGENT_AUTOMATION_CREATE,
    auditAction: "agent:automation:create",
    resultMetadataSchema: automationToolResultMetadataSchema,
    async authorizeApproval(auth, args) {
      const input = createMyAutomationProposal.inputSchema.parse(args);
      const snapshot = await actor(auth, PERMISSIONS.AGENT_AUTOMATION_CREATE);
      await authorizeAutomation(runtime.db, snapshot, input.agentSlug ?? "copilot");
      if (input.triggerType === "once")
        return !!input.runAt && Date.parse(input.runAt) > Date.now();
      if (!input.cronExpression) return false;
      computeNextRunAt(normalizeAutomationCron(input.cronExpression), new Date(), input.timezone);
      return true;
    },
  }).server(
    async (
      { noticeEnabled, emailEnabled, ...proposal },
      { context, toolCallId, setResultMetadata },
    ) => {
      const [snapshot, policy] = await Promise.all([
        actor(context, PERMISSIONS.AGENT_AUTOMATION_CREATE),
        loadAgentAutomationPolicy(runtime.settings),
      ]);
      const input = agentAutomationSchema.parse({
        ...proposal,
        timezone: proposal.timezone ?? context.preferences?.timezone,
        agentSlug: proposal.agentSlug ?? "copilot",
        timeoutMs: policy.defaultTimeoutMs,
        approvalTimeoutMinutes: policy.defaultApprovalTimeoutMinutes,
        delivery: {
          notice: { enabled: noticeEnabled ?? false },
          email: { enabled: emailEnabled ?? false },
        },
      });
      const { result } = await runWithAuditContext(
        () => service().save(snapshot, { input }),
        (diff) => context.recordCommitted?.(toolCallId!, diff),
      );
      const metadata = {
        automationId: result.id,
        automationName: result.name,
        status: result.status,
      };
      setResultMetadata?.(metadata);
      return metadata;
    },
  );
  const status = defineAgentTool({
    ...updateMyAutomationStatusProposal,
    riskLevel: "write",
    modes: ["chat"],
    permission: PERMISSIONS.AGENT_AUTOMATION_UPDATE,
    auditAction: "agent:automation:status",
    resultMetadataSchema: automationToolResultMetadataSchema,
    async authorizeApproval(auth, args, original) {
      const input = updateMyAutomationStatusProposal.inputSchema.parse(args);
      const prior = updateMyAutomationStatusProposal.inputSchema.parse(original);
      if (
        input.automationId !== prior.automationId ||
        input.automationName !== prior.automationName
      )
        return false;
      const snapshot = await actor(auth, PERMISSIONS.AGENT_AUTOMATION_UPDATE);
      const rule = await service().detail(snapshot, input.automationId);
      await authorizeAutomation(runtime.db, snapshot, rule.agentSlug);
      return rule.name === input.automationName;
    },
  }).server(
    async (
      { automationId, automationName, status },
      { context, toolCallId, setResultMetadata },
    ) => {
      const snapshot = await actor(context, PERMISSIONS.AGENT_AUTOMATION_UPDATE);
      const { result } = await runWithAuditContext(
        () =>
          service().save(snapshot, {
            id: automationId,
            expectedName: automationName,
            input: { status },
          }),
        (diff) => context.recordCommitted?.(toolCallId!, diff),
      );
      const metadata = { automationId, automationName: result.name, status: result.status };
      setResultMetadata?.(metadata);
      return metadata;
    },
  );
  return [list, create, status];
}
