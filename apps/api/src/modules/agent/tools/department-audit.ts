import {
  defineAgent,
  defineAgentTool,
  type AgentAuthContext,
  type AnyTextAdapter,
} from "@tenson/agent/server";
import { exportCardSchema, PERMISSIONS } from "@tenson/shared";
import { DEFAULT_REGIONAL_PREFERENCES } from "@tenson/shared/i18n";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { createApiTranslator } from "../../../lib/http/i18n";
import { logger } from "../../../lib/infra/observability";
import { userExportEndpoint } from "../../users/export";
import { createUserQueryRepo } from "../../users/query";
import type { AgentServices } from "../chat/runtime";

const inputSchema = z.strictObject({ deptId: z.int().positive().optional() });
const permission = PERMISSIONS.SYSTEM_USER_LIST;

function auditRequest({ deptId }: z.output<typeof inputSchema>, context: AgentAuthContext) {
  const department = deptId ?? context.deptId;
  if (department !== null) context.observeDepartment?.(department);
  const end = context.requestedAt ?? Date.now();
  return userExportEndpoint.requestSchema.parse({
    filters: {
      deptId: department,
      status: "disabled",
      bannedSince: new Date(end - 7 * 24 * 60 * 60 * 1000).toISOString(),
      bannedThrough: new Date(end).toISOString(),
    },
    rows: { kind: "filtered" },
    columns: { kind: "visible", ids: ["name", "deptName", "status"] },
  });
}

export function departmentAudit(runtime: AgentServices) {
  const users = createUserQueryRepo(runtime.db, runtime.fieldCryptoKeyRing);
  const count = defineAgentTool({
    name: "countBannedUsers",
    description:
      "Count current User bans started in the past seven days in a Department subtree. Defaults to the requester's Department.",
    permission,
    lazy: true,
    cache: true,
    riskLevel: "read",
    inputSchema,
    outputSchema: z.object({ count: z.int().nonnegative() }),
  }).server(async (input, { context }) => {
    if (!input.deptId && !context.deptId) return { count: 0 };
    const { filters } = auditRequest(input, context);
    return { count: await users.countForExport(filters, context) };
  });

  const workbook = defineAgentTool({
    name: "exportBannedUsers",
    description:
      "Only on explicit request, export the same seven-day Department ban report as Excel. Do not retry.",
    permission: userExportEndpoint.permission,
    additionalPermissions: [permission],
    lazy: true,
    // A read-only report, but each invocation reserves quota and must never be cached.
    riskLevel: "read",
    modes: ["chat"],
    inputSchema,
    resultMetadataSchema: exportCardSchema,
    outputSchema: z.object({ accepted: z.boolean(), reason: z.string().optional() }),
  }).server(async (input, { context, setResultMetadata }) => {
    const preferences = context.preferences ?? DEFAULT_REGIONAL_PREFERENCES;
    const t = createApiTranslator(preferences.locale);
    if (!context.deptId) return { accepted: false, reason: t("errors.exportDepartmentRequired") };
    try {
      const result = await runtime.exportsModule.service.executeExport(
        userExportEndpoint.bizType,
        auditRequest(input, context),
        context,
        preferences,
        "async",
        context.agentRun,
      );
      if (result.mode !== "async") throw new Error("Expected Export Job");
      const { id, fileName, totalRows } = result.job;
      setResultMetadata?.({ jobId: id, fileName, totalRows });
      return { accepted: true };
    } catch (error) {
      if (error instanceof DomainError)
        return { accepted: false, reason: t(error.messageKey, error.messageParams) };
      logger.error({ scope: "agent:export", err: error }, "Could not start Export Job");
      return { accepted: false, reason: t("excel.jobFailed") };
    }
  });

  return [count, workbook];
}
export const reviewPolicy = { name: "reviewDepartmentAudit", permission };
export function departmentReview(adapter: AnyTextAdapter) {
  const review = defineAgent({
    name: reviewPolicy.name,
    description:
      "Explain a seven-day Department ban count when an independent review is requested. Pass only the aggregate.",
    inputSchema: z.strictObject({ count: z.int().nonnegative() }),
    run: (ctx) =>
      ctx.chat({
        adapter,
        messages: [
          {
            role: "user",
            content: `Review a Department report of ${ctx.input.count} current User bans started in the last seven days. Explain what this count means and its limits. Do not infer causes, identities or trends.`,
          },
        ],
      }),
  });
  return [{ permission, agent: review }];
}
