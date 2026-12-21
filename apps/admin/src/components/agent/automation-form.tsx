import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { LiteDebouncer } from "@tanstack/pacer-lite";
import { useSelector } from "@tanstack/react-form";
import { agentAutomationSchema, validationMessage } from "@tenson/shared";
import { SUPPORTED_TIME_ZONES } from "@tenson/shared/i18n";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tenson/ui/components/collapsible";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../lib/api";
import { formatDateTime } from "../../lib/date";
import { useAdminFormat } from "../../lib/format";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { changedFields, formValidation, useAdminForm, useDialogFormAction } from "../admin-form";
import {
  buildCron,
  frequencies,
  intervals,
  parseSchedule,
  weekdays,
  type Automation,
  type AutomationOptions,
} from "./automation-schedule";
import { formatAgentRunDuration } from "./run-duration";

export interface AutomationPreset {
  name: string;
  description: string;
  cronExpression: string;
  prompt: string;
  agentSlug?: string;
  noticeEnabled?: boolean;
}

function draft(rule: Automation | null, timezone: string, preset?: AutomationPreset) {
  const { notice, email } = rule?.delivery ?? {};
  return {
    name: rule?.name ?? preset?.name ?? "",
    description: rule?.description ?? preset?.description ?? "",
    agentSlug: rule?.agentSlug ?? preset?.agentSlug ?? "",
    ...parseSchedule(rule?.cronExpression ?? preset?.cronExpression ?? "0 9 * * *"),
    timezone: rule?.timezone ?? timezone,
    prompt: rule?.prompt ?? preset?.prompt ?? "",
    timeoutMs: rule?.timeoutMs ?? 300000,
    status: rule?.status ?? "enabled",
    delivery: {
      notice: {
        enabled: rule ? !!notice?.enabled : !!preset?.noticeEnabled,
        title: notice?.title ?? "",
      },
      email: {
        enabled: !!email?.enabled,
        subject: email?.subject ?? "",
      },
    },
  };
}

const validation = z.custom<ReturnType<typeof draft>>().transform((value, ctx) => {
  const {
    name,
    description,
    agentSlug,
    timezone,
    prompt,
    timeoutMs,
    status,
    delivery: { notice, email },
  } = value;
  const result = agentAutomationSchema.safeParse({
    name,
    description: description.trim() || null,
    agentSlug,
    timezone,
    prompt,
    timeoutMs,
    status,
    cronExpression: buildCron(value),
    delivery: {
      ...(notice.enabled && { notice: { ...notice, title: notice.title.trim() || undefined } }),
      ...(email.enabled && { email: { ...email, subject: email.subject.trim() || undefined } }),
    },
  });
  if (result.success) return result.data;
  for (const issue of result.error.issues) {
    if (issue.path[0] === "cronExpression" && !value.time && value.frequency !== "custom") {
      ctx.addIssue({
        code: "custom",
        path: ["time"],
        message: validationMessage("validation.automationTime"),
      });
    } else ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
  }
  return z.NEVER;
});

export function AutomationForm({
  editing,
  preset,
  options,
  onClose,
  onCreated,
}: {
  editing: Automation | null;
  preset?: AutomationPreset;
  options: AutomationOptions;
  onClose: () => void;
  onCreated?: () => void;
}) {
  const t = useTranslations("agent.automations");
  const locale = useLocale();
  const { formatNumber } = useAdminFormat();
  const action = useDialogFormAction(() => {
    if (!editing) onCreated?.();
    onClose();
  });
  const [initial] = useState(() => draft(editing, options.defaultTimezone, preset));
  const form = useAdminForm({
    defaultValues: initial,
    ...formValidation(validation),
    onSubmit: async ({ value }) => {
      const body = validation.parse(value);
      const config = {
        invalidateKeys: INVALIDATE_SCOPES.agentAutomations,
        fallbackError: t("failedAction"),
        successMessage: t("saved"),
      };
      if (editing) {
        const patch = changedFields(validation.parse(initial), body);
        if (!Object.keys(patch).length) return onClose();
        await action.run(
          (api) =>
            api.PATCH("/api/agent/automations/{id}", {
              params: { path: { id: editing.id } },
              body: patch,
            }),
          config,
        );
      } else await action.run((api) => api.POST("/api/agent/automations", { body }), config);
    },
  });
  const frequency = useSelector(form.store, (s) => s.values.frequency);
  const expression = useSelector(form.store, (s) => buildCron(s.values));
  const timezone = useSelector(form.store, (s) => s.values.timezone);
  const slug = useSelector(form.store, (s) => s.values.agentSlug);
  const timeoutMs = useSelector(form.store, (s) => s.values.timeoutMs);
  const [previewExpression, setPreviewExpression] = useState(expression);
  const debounce = useMemo(() => new LiteDebouncer(setPreviewExpression, { wait: 250 }), []);
  useEffect(() => {
    debounce.maybeExecute(expression);
    return debounce.cancel;
  }, [expression, debounce]);
  const preview = $api.useQuery(
    "get",
    "/api/agent/automations/cron-preview",
    { params: { query: { expression: previewExpression, timezone } } },
    { enabled: !!previewExpression && !!timezone, retry: false },
  );
  const agents = options.agents.map((a) => ({ value: a.slug, label: a.name }));
  const zones = useMemo(
    () =>
      Array.from(new Set([initial.timezone, ...SUPPORTED_TIME_ZONES]), (value) => ({
        value,
        label: value,
      })),
    [initial.timezone],
  );
  const current = previewExpression === expression;
  const isThreeCols = frequency === "weekly" || frequency === "monthly";
  const nextRun = preview.data?.nextRuns[0];

  return (
    <form.AppForm>
      <form.Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        contentClassName="max-h-[85dvh] sm:max-w-xl"
        title={t(editing ? "editTitle" : "create")}
        description={t("privateHint")}
        submitLabel={t("save")}
        submitDisabled={!current || preview.isFetching || preview.isError}
      >
        <div className="grid gap-3.5 *:min-w-0 sm:grid-cols-2">
          <form.AppField name="name">
            {(field) => <field.Text required label={t("name")} maxLength={100} />}
          </form.AppField>
          <form.AppField name="agentSlug">
            {(field) => (
              <field.Select
                required
                label={t("agent")}
                items={agents}
                value={slug || null}
                placeholder={t("agent")}
              />
            )}
          </form.AppField>
        </div>

        <form.AppField name="prompt">
          {(field) => (
            <field.Textarea
              required
              label={t("prompt")}
              maxLength={8000}
              placeholder={t("placeholder")}
              className="min-h-24"
            />
          )}
        </form.AppField>

        <div className="space-y-2.5">
          <div
            className={cn(
              "grid gap-3 *:min-w-0",
              isThreeCols ? "sm:grid-cols-3" : "sm:grid-cols-2",
            )}
          >
            <form.AppField name="frequency">
              {(field) => (
                <field.Select
                  label={t("frequency")}
                  items={frequencies.map((value) => ({ value, label: t(value) }))}
                  onValueChange={(next) => {
                    if (next === "custom" && frequency !== "custom")
                      form.setFieldValue("cronExpression", expression);
                    field.handleChange(next);
                  }}
                />
              )}
            </form.AppField>

            {frequency === "weekly" && (
              <form.AppField name="weekday">
                {(field) => <field.Select label={t("weekday")} items={weekdays(locale)} />}
              </form.AppField>
            )}

            {frequency === "monthly" && (
              <form.AppField name="monthday">
                {(field) => (
                  <field.Select
                    label={t("monthday")}
                    items={Array.from({ length: 31 }, (_, i) => ({
                      value: String(i + 1),
                      label: t("dayOfMonth", { day: i + 1 }),
                    }))}
                    description={Number(field.state.value) > 28 ? t("monthlyHint") : undefined}
                  />
                )}
              </form.AppField>
            )}

            {frequency === "custom" ? (
              <form.AppField name="cronExpression">
                {(field) => (
                  <field.Text
                    className="font-mono"
                    label={t("cron")}
                    placeholder="0 9 * * 1-5"
                    required
                    maxLength={100}
                  />
                )}
              </form.AppField>
            ) : frequency === "hourly" ? (
              <form.AppField name="interval">
                {(field) => (
                  <field.Select
                    label={t("interval")}
                    description={t("intervalHint")}
                    items={intervals.map((value) => ({
                      value,
                      label: t("everyHours", { count: Number(value) }),
                    }))}
                  />
                )}
              </form.AppField>
            ) : (
              <form.AppField name="time">
                {(field) => <field.Text type="time" label={t("time")} required />}
              </form.AppField>
            )}
          </div>

          <div aria-live="polite" className="text-xs">
            {!expression ? (
              <p className="text-muted-foreground">{t("emptySchedule")}</p>
            ) : !current || preview.isFetching ? (
              <Skeleton className="h-4 w-56" />
            ) : preview.isError ? (
              <p role="alert" className="text-destructive">
                {t("invalid")}
              </p>
            ) : frequency === "custom" && preview.data ? (
              <div className="rounded-lg border border-border/60 bg-muted/35 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{t("preview")}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{timezone}</span>
                </div>
                <ol className="mt-1.5 grid gap-1 font-mono text-[11px] text-muted-foreground tabular-nums sm:grid-cols-2">
                  {preview.data.nextRuns.map((date) => (
                    <li key={date}>{formatDateTime(date, { locale, timezone })}</li>
                  ))}
                </ol>
              </div>
            ) : nextRun ? (
              <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                <span>
                  {t("next")} ·{" "}
                  <span className="font-mono text-foreground tabular-nums">
                    {formatDateTime(nextRun, { locale, timezone })}
                  </span>
                </span>
                <span className="font-mono text-[11px]">({timezone})</span>
              </p>
            ) : null}
          </div>
        </div>

        <div className="space-y-3 border-t pt-3.5">
          <p className="text-xs font-medium text-muted-foreground">{t("delivery")}</p>
          <div className="grid gap-3">
            {(["notice", "email"] as const).map((channel) => (
              <form.AppField key={channel} name={`delivery.${channel}.enabled`}>
                {(field) => (
                  <div className="space-y-2.5">
                    <field.Switch
                      label={t(channel)}
                      description={channel === "email" ? options.userEmail : undefined}
                    />
                    {field.state.value &&
                      (channel === "notice" ? (
                        <form.AppField name="delivery.notice.title">
                          {(title) => <title.Text label={t("noticeTitle")} maxLength={200} />}
                        </form.AppField>
                      ) : (
                        <form.AppField name="delivery.email.subject">
                          {(subject) => <subject.Text label={t("subject")} maxLength={200} />}
                        </form.AppField>
                      ))}
                  </div>
                )}
              </form.AppField>
            ))}
          </div>
        </div>

        <Collapsible className="space-y-3 border-t pt-3.5">
          <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground">
            <span>{t("advanced")}</span>
            <span className="ms-auto font-mono text-[11px]">
              {timezone} · {formatAgentRunDuration(timeoutMs, formatNumber, "—")}
            </span>
            <HugeiconsIcon
              aria-hidden
              icon={ArrowDown01Icon}
              className="size-3.5 transition-transform group-aria-expanded:rotate-180"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="grid gap-3 pt-1">
              <form.AppField name="description">
                {(field) => <field.Text label={t("description")} maxLength={1000} />}
              </form.AppField>
              <div className="grid gap-3 *:min-w-0 sm:grid-cols-2">
                <form.AppField name="timezone">
                  {(field) => (
                    <field.Combobox label={t("timezone")} items={zones} showClear={false} />
                  )}
                </form.AppField>
                <form.AppField name="timeoutMs">
                  {(field) => (
                    <field.Number
                      label={t("timeout")}
                      required
                      min={10000}
                      max={1800000}
                      step={1000}
                    />
                  )}
                </form.AppField>
              </div>
              <p className="text-xs text-muted-foreground">{t("overlap")}</p>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </form.Dialog>
    </form.AppForm>
  );
}
