import type { AgentMeter } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import type { Quota, Usage } from "@tenson/metering";
import { eq } from "drizzle-orm";

import type { ApiRuntime } from "../../lib/runtime";
import { applicableQuotas } from "../metering/policies";
import { loadMeteringEnforcementMode } from "./policy";

export function createAgentMeter({
  db,
  metering,
  settings,
}: Pick<ApiRuntime, "db" | "metering"> & Partial<Pick<ApiRuntime, "settings">>):
  | AgentMeter
  | undefined {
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
      const mode = await loadMeteringEnforcementMode(settings);
      if (mode === "off" || mode === "observe") return { status: 200 };
      const { measured, immediate } = await policies(usage);
      return metering.guard.consume(
        [...immediate, ...measured.map((rule) => ({ ...rule, measured: "admission" as const }))],
        usage,
      );
    },
    async record(usage) {
      const mode = await loadMeteringEnforcementMode(settings);
      if (mode === "off") return;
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
