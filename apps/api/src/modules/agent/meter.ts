import type { AgentMeter } from "@workspace/agent/server";
import { schema } from "@workspace/db";
import type { Quota, Usage } from "@workspace/metering";
import { eq } from "drizzle-orm";

import type { ApiRuntime } from "../../lib/runtime";
import { applicableQuotas } from "../metering/policies";

export function createAgentMeter({
  db,
  metering,
}: Pick<ApiRuntime, "db" | "metering">): AgentMeter | undefined {
  if (!metering) return;
  async function policies(usage: Usage) {
    const [row] = await db
      .select({
        requests: applicableQuotas({ ...usage, metricCode: "ai.requests" }),
        tokens: applicableQuotas({
          ...usage,
          metricCode: usage.metricCode === "eval.judge" ? "eval.judge" : "ai.tokens",
        }),
      })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, usage.userId));
    if (!row) throw new Error("Missing usage owner");
    const measured: Quota[] = [...row.tokens],
      immediate: Quota[] = [];
    if (usage.metricCode === "eval.judge") return { measured, immediate };
    for (const rule of row.requests)
      (rule.period === "monthCost" ? measured : immediate).push(rule);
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
      if (usage.metricCode !== "ai.tokens" && usage.metricCode !== "eval.judge") return;
      const { measured } = await policies(usage);
      await metering.guard.consume(
        measured.map((rule) => ({ ...rule, measured: "settlement" })),
        usage,
      );
    },
  };
}
