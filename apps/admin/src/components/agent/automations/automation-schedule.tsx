import type { ApiComponents } from "@tenson/api-client";
import { useLocale, useTranslations } from "use-intl";

import { formatDateTime } from "../../../lib/i18n/date";
export type Automation = ApiComponents["schemas"]["AgentAutomation"];
export type AutomationOptions = ApiComponents["schemas"]["AgentAutomationOptions"];
export const frequencies = ["once", "daily", "weekly", "monthly", "hourly", "custom"] as const;
// Cron steps restart at midnight. Only divisors of 24 keep equal intervals across days.
export const intervals = ["1", "2", "3", "4", "6", "8", "12"];
export function parseSchedule(expression: string) {
  const draft = {
    frequency: "custom" as (typeof frequencies)[number],
    time: "09:00",
    weekday: ["1"],
    monthday: "1",
    interval: "2",
    cronExpression: expression,
  };
  const step = /^0 \*\/(\d+) \* \* \*$/.exec(expression);
  if (step && intervals.includes(step[1]!)) {
    draft.frequency = "hourly";
    draft.interval = step[1]!;
    return draft;
  }
  const match = /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) \* (\*|[0-6](?:,[0-6])*)$/.exec(expression);
  if (!match) return draft;
  const [, minute, hour, day, weekday] = match;
  if (day !== "*" && weekday !== "*") return draft;
  draft.time = hour!.padStart(2, "0") + ":" + minute!.padStart(2, "0");
  if (weekday !== "*") {
    draft.frequency = "weekly";
    draft.weekday = weekday!.split(",");
  } else if (day !== "*") {
    draft.frequency = "monthly";
    draft.monthday = String(Number(day));
  } else draft.frequency = "daily";
  return draft;
}

export function buildCron(schedule: ReturnType<typeof parseSchedule>) {
  const { frequency, time, weekday, monthday, interval, cronExpression } = schedule;
  if (frequency === "once") return "";
  if (frequency === "custom") return cronExpression.trim();
  if (frequency === "hourly") return `0 */${interval} * * *`;
  if (!time || (frequency === "weekly" && !weekday.length)) return "";
  const [hour, minute] = time.split(":").map(Number);
  return [
    minute,
    hour,
    frequency === "monthly" ? monthday : "*",
    "*",
    frequency === "weekly" ? weekday.join(",") : "*",
  ].join(" ");
}

export function weekdays(locale: string) {
  const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, n) => ({
    value: String(n),
    label: format.format(Date.UTC(2024, 0, 7 + n)),
  }));
}
export function Schedule({
  rule,
}: {
  rule: Pick<Automation, "triggerType" | "cronExpression" | "runAt" | "timezone">;
}) {
  const t = useTranslations("agent.automations");
  const locale = useLocale();
  const { frequency, time, weekday, monthday, interval } = parseSchedule(rule.cronExpression);
  function label() {
    switch (rule.triggerType === "once" ? "once" : frequency) {
      case "once":
        return (
          <>
            {t("once")} · {formatDateTime(rule.runAt, { locale, timezone: rule.timezone })}
          </>
        );
      case "daily":
        return t("dailyAt", { time });
      case "weekly":
        return t("weeklyAt", {
          time,
          day: weekday.map((day) => weekdays(locale)[Number(day)]!.label).join(" / "),
        });
      case "monthly":
        return t("monthlyAt", { time, day: monthday });
      case "hourly":
        return t("everyHours", { count: Number(interval) });
      case "custom":
        return <code>{rule.cronExpression}</code>;
    }
  }
  return <span className="wrap-anywhere">{label()}</span>;
}
