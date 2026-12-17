import {
  createAgentRuntime,
  defineAgentProfile,
  defineAgentTool,
  openaiCompatibleText,
  threadOwner,
  type AgentMeter,
  type SkillMode,
  type AnyTextAdapter,
} from "@workspace/agent/server";
import { schema } from "@workspace/db";
import type { Quota, Usage } from "@workspace/metering";
import { ERROR_CODES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { jsonHttpError, mapStatusToErrorCode } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/i18n";
import { logger } from "../../lib/observability";
import type { AppBindings, ApiErrorStatus, createOpenAPIApp } from "../../lib/openapi";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import { applicableQuotas } from "../metering/policies";
import { departmentAudit } from "./department-audit";
import { agentId, chatPolicy, reportAgentStoreError } from "./route";

export type AgentConfig = (
  | { model: string; apiKey: string; baseURL: string }
  | { adapter: AnyTextAdapter }
) & { skills?: SkillMode };

function createAgentMeter({ db, metering }: ApiRuntime): AgentMeter | undefined {
  if (!metering) return;
  async function policies(usage: Usage) {
    const [row] = await db
      .select({
        requests: applicableQuotas({ ...usage, metricCode: "ai.requests" }),
        tokens: applicableQuotas({ ...usage, metricCode: "ai.tokens" }),
      })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, usage.userId));
    if (!row) throw new Error("Missing usage owner");
    const measured: Quota[] = [],
      immediate: Quota[] = [];
    for (const rule of row.requests)
      (rule.period === "monthCost" ? measured : immediate).push(rule);
    for (const rule of row.tokens)
      (rule.period === "monthCost" || rule.period === "month" ? measured : immediate).push(rule);
    return { measured, immediate };
  }
  return {
    async admit(usage) {
      const { measured, immediate } = await policies(usage);
      return metering.guard.consume(
        [...immediate, ...measured.map((rule) => ({ ...rule, measured: "admission" as const }))],
        usage,
      );
    },
    async record(usage) {
      metering.record(usage);
      if (usage.metricCode !== "ai.tokens") return;
      const { measured } = await policies(usage);
      await metering.guard.consume(
        measured.map((rule) => ({ ...rule, measured: "settlement" })),
        usage,
      );
    },
  };
}

export function mountAgentChat(
  app: ReturnType<typeof createOpenAPIApp>,
  runtime: ApiRuntime,
  config: AgentConfig,
) {
  const countMyConversations = defineAgentTool({
    name: "countMyConversations",
    description: "Count the current User's conversations with this copilot, including this one.",
    permission: chatPolicy.permission,
    riskLevel: "read",
    inputSchema: z.strictObject({}),
    outputSchema: z.object({ count: z.int().nonnegative() }),
  }).server(async (_, { context }) => ({
    count: await runtime.db.$count(schema.agentThreads, threadOwner({ ...context, agentId })),
  }));
  const adapter =
    "adapter" in config
      ? config.adapter
      : openaiCompatibleText(config.model, {
          baseURL: config.baseURL,
          apiKey: config.apiKey,
          api: "chat-completions",
        });
  const audit = departmentAudit(runtime, adapter);
  const agent = createAgentRuntime({
    db: runtime.db,
    redis: runtime.redis,
    prefix: REDIS_KEY_PREFIXES.agent,
    storage: runtime.objectStorage,
    adapter,
    profile: defineAgentProfile({
      id: agentId,
      skills: config.skills ?? "both",
      tools: [countMyConversations, ...audit.tools],
      subagents: audit.subagents,
    }),
    meter: createAgentMeter(runtime),
    onError: () => logger.error({ scope: "agent" }, "Conversation failed"),
    onStoreError: reportAgentStoreError,
  });
  const router = new Hono<AppBindings>();
  const path = "/api/agents/:agentId/chat";
  router.use(path, ...runtime.protect(chatPolicy));
  router.on(["GET", "POST"], [path], async (c) => {
    if (c.req.param("agentId") !== agentId) return c.notFound();
    const apiKeyId = c.get("apiKeyId");
    const snapshot = requireAuthzContext(c);
    const response = await agent.handle(
      c.req.raw,
      {
        ...snapshot,
        requestedAt: Date.now(),
        preferences: getRequestPreferences(c),
        apiKeyId,
        impersonatedBy: apiKeyId ? null : requireAuthContext(c).impersonatedBy,
      },
      c.get("requestId"),
    );
    c.header("Cache-Control", "private, no-store");
    if (response.ok) return response;
    const retry = response.headers.get("Retry-After");
    if (retry) c.header("Retry-After", retry);
    if (response.status === 402)
      return jsonHttpError(c, 402, ERROR_CODES.RATE_LIMITED, "errors.quotaExceeded");
    return jsonHttpError(
      c,
      response.status as ApiErrorStatus,
      mapStatusToErrorCode(response.status),
    );
  });
  app.route("/", router);
  return agent;
}
