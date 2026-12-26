import {
  Clock01Icon,
  Notification02Icon,
  PencilEdit02Icon,
  TimeScheduleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { LiteDebouncer } from "@tanstack/pacer-lite";
import { useSelector } from "@tanstack/react-form";
import { agentAutomationSchema, validationMessage } from "@tenson/shared";
import { SUPPORTED_TIME_ZONES } from "@tenson/shared/i18n";
import { Button } from "@tenson/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { cn } from "@tenson/ui/lib/utils";
import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import {
  formatDateTime,
  DATE_TIME_INPUT_PATTERN,
  parseDateTimeInput,
} from "../../../lib/i18n/date";
import {
  changedFields,
  formValidation,
  useAdminForm,
  useDialogFormAction,
} from "../../form/admin-form";
import { useDiscardConfirmDialog } from "../../form/unsaved-changes";
import { ChatSetup } from "../chat/chat-setup";
import { useAgentCapabilitiesQuery } from "../shared/capabilities";
import {
  buildCron,
  frequencies,
  intervals,
  parseSchedule,
  Schedule,
  weekdays,
  type Automation,
  type AutomationOptions,
} from "./automation-schedule";

export interface AutomationPreset {
  name: string;
  description: string;
  cronExpression: string;
  prompt: string;
  agentSlug?: string;
  noticeEnabled?: boolean;
}

const promptVariables = ["now", "last_run_at", "last_success_at", "automation_name"] as const;

function draft(rule: Automation | null, options: AutomationOptions, preset?: AutomationPreset) {
  const { notice, email } = rule?.delivery ?? {};
  const schedule = parseSchedule(rule?.cronExpression ?? preset?.cronExpression ?? "0 9 * * *");
  if (rule?.triggerType === "once") schedule.frequency = "once";
  return {
    name: rule?.name ?? preset?.name ?? "",
    description: rule?.description ?? preset?.description ?? "",
    agentSlug: rule?.agentSlug ?? preset?.agentSlug ?? options.agents[0]?.slug ?? "",
    ...schedule,
    runAt: rule?.runAt
      ? formatDateTime(
          rule.runAt,
          { timezone: rule.timezone, locale: "en-US" },
          DATE_TIME_INPUT_PATTERN,
        )
      : "",
    accessLevel: rule?.accessLevel ?? ("confirm" as Automation["accessLevel"]),
    carryLastResult: rule?.carryLastResult ?? false,
    approvalHours: (rule?.approvalTimeoutMinutes ?? 1440) / 60,
    timezone: rule?.timezone ?? options.defaultTimezone,
    prompt: rule?.prompt ?? preset?.prompt ?? "",
    timeoutMinutes: (rule?.timeoutMs ?? 300000) / 60000,
    status: rule?.status ?? "enabled",
    delivery: {
      notice: {
        enabled: rule ? !!notice?.enabled : (preset?.noticeEnabled ?? false),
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
    status,
    delivery: { notice, email },
  } = value;
  const result = agentAutomationSchema.safeParse({
    name,
    description: description.trim() || null,
    agentSlug,
    timezone,
    prompt,
    timeoutMs: Math.round(value.timeoutMinutes * 60000),
    triggerType: value.frequency === "once" ? "once" : "cron",
    runAt: value.frequency === "once" ? parseDateTimeInput(value.runAt, timezone) : null,
    approvalTimeoutMinutes: Math.round(value.approvalHours * 60),
    accessLevel: value.accessLevel,
    carryLastResult: value.carryLastResult,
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
    } else {
      const field = issue.path[0];
      const path =
        field === "timeoutMs"
          ? ["timeoutMinutes"]
          : field === "approvalTimeoutMinutes"
            ? ["approvalHours"]
            : issue.path;
      ctx.addIssue({ code: "custom", message: issue.message, path });
    }
  }
  return z.NEVER;
});

function tabForField(key: string) {
  if (["name", "agentSlug", "prompt", "description"].includes(key)) return "basic";
  if (key.startsWith("delivery") || key === "approvalHours" || key === "timeoutMinutes")
    return "execution";
  return "plan";
}

export function AutomationEditorDialog({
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

  const action = useDialogFormAction(() => {
    if (!editing) onCreated?.();
    onClose();
  });
  const [initial] = useState(() => draft(editing, options, preset));
  const [tab, setTab] = useState("basic");
  const form = useAdminForm({
    onSubmitInvalid: ({ formApi }) => {
      const invalid = Object.keys(formApi.state.fieldMeta).find(
        (key) => formApi.state.fieldMeta[key as keyof typeof initial]?.errors.length,
      );
      if (invalid) setTab(tabForField(invalid));
    },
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
  const weekday = useSelector(form.store, (s) => s.values.weekday);
  const expression = useSelector(form.store, (s) => buildCron(s.values));
  const timezone = useSelector(form.store, (s) => s.values.timezone);
  const slug = useSelector(form.store, (s) => s.values.agentSlug);
  const enabled = useSelector(form.store, (s) => s.values.status === "enabled");
  const capabilities = useAgentCapabilitiesQuery({ agentId: slug, enabled: !!slug && enabled });
  const missingMail =
    useSelector(form.store, (s) => s.values.delivery.email.enabled) && !options.mailConfigured;
  const pending = useSelector(form.store, (s) => s.isSubmitting);
  const access = useSelector(form.store, (s) => s.values.accessLevel);
  const runAt = useSelector(form.store, (s) => s.values.runAt);
  const submissionAttempts = useSelector(form.store, (s) => s.submissionAttempts);
  const errorTabs = useSelector(form.store, (s) => {
    const invalid = new Set<string>();
    for (const [key, meta] of Object.entries(s.fieldMeta)) {
      if (meta?.errors.length && (s.submissionAttempts > 0 || meta.isTouched)) {
        invalid.add(tabForField(key));
      }
    }
    return invalid;
  });
  const once = frequency === "once";
  const showUpcomingRuns = frequency === "custom" || (frequency === "weekly" && weekday.length > 1);
  const { confirmDiscard, dialog } = useDiscardConfirmDialog();
  async function close() {
    if (!pending && (form.state.isDefaultValue || (await confirmDiscard()))) onClose();
  }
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
    { enabled: !once && !!previewExpression && !!timezone, retry: false },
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
  const current = once || previewExpression === expression;
  const isThreeCols = frequency === "monthly";
  const nextRun = once
    ? parseDateTimeInput(runAt, timezone)
    : current
      ? preview.data?.nextRuns[0]
      : undefined;
  const [openedAt] = useState(Date.now);
  const invalidDate =
    once &&
    (!nextRun ||
      Date.parse(nextRun) <= openedAt ||
      formatDateTime(nextRun, { locale, timezone }, DATE_TIME_INPUT_PATTERN) !== runAt);
  const disabled =
    (enabled && !capabilities.data?.chatReady) ||
    missingMail ||
    pending ||
    !current ||
    (once ? invalidDate : !expression || preview.isFetching || preview.isError);

  const tabs = [
    { key: "basic", icon: PencilEdit02Icon },
    { key: "plan", icon: TimeScheduleIcon },
    { key: "execution", icon: Notification02Icon },
  ] as const;

  return (
    <form.AppForm>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) void close();
        }}
      >
        <DialogContent className="flex max-h-[85dvh] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[620px]">
          <DialogHeader className="px-6 pe-12 pt-5 pb-3">
            <DialogTitle>{t(editing ? "editTitle" : "create")}</DialogTitle>
            <DialogDescription>{t("privateHint")}</DialogDescription>
            {enabled && <ChatSetup data={capabilities.data} failed={capabilities.isError} />}
            {missingMail && <output>{t("mailUnavailable")}</output>}
          </DialogHeader>
          <form.Form
            protectUnsaved
            blocked={disabled}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            <Tabs
              value={tab}
              onValueChange={(next) => {
                if (next) setTab(next);
              }}
              className="flex min-h-0 min-w-0 flex-1 flex-col gap-0"
            >
              <div className="border-b border-border/70 px-6">
                <TabsList
                  variant="line"
                  className="h-10 w-full justify-start gap-2 rounded-none p-0"
                >
                  {tabs.map(({ key, icon }) => (
                    <TabsTrigger
                      key={key}
                      value={key}
                      className="flex-none gap-1.5 rounded-none px-2.5 py-2 text-sm"
                    >
                      <HugeiconsIcon aria-hidden icon={icon} className="size-4" />
                      <span>{t(key)}</span>
                      {errorTabs.has(key) && (
                        <span aria-hidden className="size-1.5 rounded-full bg-destructive" />
                      )}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
              <ScrollArea
                className="min-h-0 min-w-0 flex-1"
                viewportRender={
                  <div className="max-h-[min(56dvh,440px)] min-w-0 overflow-x-hidden! px-6 py-5" />
                }
              >
                <TabsContent value="basic" className="min-w-0 space-y-4">
                  <div className="grid gap-3.5 *:min-w-0 sm:grid-cols-2">
                    <form.AppField name="name">
                      {(field) => (
                        <field.Text
                          required
                          label={t("name")}
                          placeholder={t("namePlaceholder")}
                          maxLength={100}
                        />
                      )}
                    </form.AppField>
                    <form.AppField name="agentSlug">
                      {(field) => (
                        <field.Select
                          required
                          label={t("agent")}
                          items={agents}
                          value={slug || null}
                          placeholder={t("agentPlaceholder")}
                        />
                      )}
                    </form.AppField>
                  </div>

                  <div className="space-y-2">
                    <form.AppField name="prompt">
                      {(field) => (
                        <field.Textarea
                          required
                          label={t("prompt")}
                          maxLength={8000}
                          placeholder={t("placeholder")}
                          className="min-h-28"
                        />
                      )}
                    </form.AppField>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="shrink-0">{t("variables")}</span>
                      {promptVariables.map((key) => (
                        <Button
                          key={key}
                          type="button"
                          variant="secondary"
                          size="xs"
                          title={t(`varHints.${key}`)}
                          className="h-6 rounded-md px-2 font-mono text-[11px] hover:bg-primary/10 hover:text-primary"
                          onClick={(event) => {
                            const node = event.currentTarget
                              .closest("form")
                              ?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
                            const value = form.getFieldValue("prompt");
                            const start = node?.selectionStart ?? value.length;
                            const token = "{{" + key + "}}";
                            form.setFieldValue(
                              "prompt",
                              value.slice(0, start) +
                                token +
                                value.slice(node?.selectionEnd ?? start),
                            );
                            requestAnimationFrame(() => {
                              node?.focus();
                              node?.setSelectionRange(start + token.length, start + token.length);
                            });
                          }}
                        >
                          {"{{" + key + "}}"}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <form.AppField name="description">
                    {(field) => (
                      <field.Text
                        label={t("description")}
                        placeholder={t("descriptionPlaceholder")}
                        maxLength={1000}
                      />
                    )}
                  </form.AppField>
                </TabsContent>

                <TabsContent value="plan" className="min-w-0 space-y-4">
                  <div className="space-y-4 rounded-xl border border-border/70 bg-muted/15 p-4">
                    <div
                      className={cn(
                        "grid gap-3.5 *:min-w-0",
                        isThreeCols ? "sm:grid-cols-3" : "sm:grid-cols-2",
                      )}
                    >
                      <form.AppField name="frequency">
                        {(field) => (
                          <field.Select
                            label={t("frequency")}
                            items={frequencies.map((value) => ({ value, label: t(value) }))}
                            onValueChange={(next) => {
                              if (next === "custom" && frequency !== "custom") {
                                form.setFieldValue(
                                  "cronExpression",
                                  expression || form.getFieldValue("cronExpression") || "0 9 * * *",
                                );
                              }
                              field.handleChange(next);
                            }}
                          />
                        )}
                      </form.AppField>

                      {frequency === "monthly" && (
                        <form.AppField name="monthday">
                          {(field) => (
                            <field.Select
                              label={t("monthday")}
                              items={Array.from({ length: 31 }, (_, i) => ({
                                value: String(i + 1),
                                label: t("dayOfMonth", { day: i + 1 }),
                              }))}
                              description={
                                Number(field.state.value) > 28 ? t("monthlyHint") : undefined
                              }
                            />
                          )}
                        </form.AppField>
                      )}

                      {once ? (
                        <form.AppField name="runAt">
                          {(field) => (
                            <field.DateTimePicker
                              required
                              label={t("runAt")}
                              showSeconds
                              timeZone={timezone}
                            />
                          )}
                        </form.AppField>
                      ) : frequency === "custom" ? (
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

                    {frequency === "weekly" && (
                      <form.AppField name="weekday">
                        {(field) => (
                          <field.CheckboxGroup
                            label={t("weekday")}
                            required
                            items={weekdays(locale)}
                          />
                        )}
                      </form.AppField>
                    )}

                    <form.AppField name="timezone">
                      {(field) => (
                        <field.Combobox label={t("timezone")} items={zones} showClear={false} />
                      )}
                    </form.AppField>
                  </div>

                  {once ? (
                    invalidDate &&
                    (runAt || submissionAttempts > 0 ? (
                      <p role="alert" className="text-xs text-destructive">
                        {t("invalidDate")}
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t("invalidDate")}</p>
                    ))
                  ) : (
                    <div aria-live="polite" className="text-xs">
                      {!expression ? (
                        <p className="text-muted-foreground">{t("emptySchedule")}</p>
                      ) : !current || preview.isFetching ? (
                        <Skeleton className="h-12 w-full rounded-xl" />
                      ) : preview.isError ? (
                        <p role="alert" className="text-destructive">
                          {t("invalid")}
                        </p>
                      ) : preview.data ? (
                        <div className="space-y-2.5 rounded-xl border border-border/70 bg-muted/25 p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 font-medium text-foreground">
                              <HugeiconsIcon
                                aria-hidden
                                icon={Clock01Icon}
                                className="size-3.5 text-muted-foreground"
                              />
                              <Schedule
                                rule={{
                                  triggerType: "cron",
                                  cronExpression: expression,
                                  runAt: null,
                                  timezone,
                                }}
                              />
                            </span>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {timezone}
                            </span>
                          </div>
                          {showUpcomingRuns && (
                            <div className="border-t border-border/60 pt-2">
                              <p className="mb-1.5 font-medium text-muted-foreground">
                                {t("preview")}
                              </p>
                              <ol className="grid gap-1 font-mono text-[11px] text-muted-foreground tabular-nums sm:grid-cols-2">
                                {preview.data.nextRuns.map((date) => (
                                  <li key={date}>{formatDateTime(date, { locale, timezone })}</li>
                                ))}
                              </ol>
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                </TabsContent>

                <TabsContent
                  value="execution"
                  className="min-w-0 space-y-3.5 wrap-anywhere [&_[role=radio]]:min-h-7 [&_[role=radio]]:min-w-0 [&_[role=radio]]:whitespace-normal [&_[role=radiogroup]]:h-auto"
                >
                  <div className="space-y-3.5 rounded-xl border border-border/70 bg-muted/15 p-4">
                    <form.AppField name="accessLevel">
                      {(field) => (
                        <field.Segmented
                          fullWidth
                          size="sm"
                          label={t("access")}
                          description={t(`${access}Hint`)}
                          items={(["read_only", "confirm", "auto_write"] as const).map((value) => ({
                            value,
                            label: t(value),
                          }))}
                        />
                      )}
                    </form.AppField>
                    <div className="border-t border-border/60 pt-3">
                      <form.AppField name="carryLastResult">
                        {(field) => (
                          <field.Switch label={t("carry")} description={t("carryHint")} />
                        )}
                      </form.AppField>
                    </div>
                  </div>

                  <div className="space-y-3 rounded-xl border border-border/70 bg-muted/15 p-4">
                    <p className="text-xs font-medium text-muted-foreground">{t("success")}</p>
                    <div className="space-y-3">
                      {(["notice", "email"] as const).map((channel) => (
                        <form.AppField key={channel} name={`delivery.${channel}.enabled`}>
                          {(field) => (
                            <div className="space-y-2.5">
                              <field.Switch
                                label={t(channel)}
                                disabled={
                                  channel === "email" &&
                                  !options.mailConfigured &&
                                  !field.state.value
                                }
                                description={
                                  channel === "email"
                                    ? options.mailConfigured
                                      ? options.userEmail
                                      : t("mailUnavailable")
                                    : undefined
                                }
                              />
                              {field.state.value &&
                                (channel === "notice" ? (
                                  <form.AppField name="delivery.notice.title">
                                    {(title) => (
                                      <title.Text
                                        label={t("noticeTitle")}
                                        placeholder={t("noticeTitlePlaceholder")}
                                        maxLength={200}
                                      />
                                    )}
                                  </form.AppField>
                                ) : (
                                  <form.AppField name="delivery.email.subject">
                                    {(subject) => (
                                      <subject.Text
                                        label={t("subject")}
                                        placeholder={t("subjectPlaceholder")}
                                        maxLength={200}
                                      />
                                    )}
                                  </form.AppField>
                                ))}
                            </div>
                          )}
                        </form.AppField>
                      ))}
                    </div>
                    <p className="border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                      {t("failureHint")}
                    </p>
                  </div>

                  <div className="space-y-2.5 rounded-xl border border-border/70 bg-muted/15 p-4">
                    <p className="text-xs font-medium text-muted-foreground">{t("limits")}</p>
                    <div className="grid gap-3.5 *:min-w-0 sm:grid-cols-2">
                      {access !== "read_only" && (
                        <form.AppField name="approvalHours">
                          {(field) => (
                            <field.Number
                              label={t("approvalTimeout")}
                              min={1 / 60}
                              max={168}
                              required
                            />
                          )}
                        </form.AppField>
                      )}
                      <form.AppField name="timeoutMinutes">
                        {(field) => (
                          <field.Number label={t("duration")} required min={1 / 6} max={30} />
                        )}
                      </form.AppField>
                    </div>
                    <p className="text-xs text-muted-foreground">{t("overlap")}</p>
                  </div>
                </TabsContent>
              </ScrollArea>
            </Tabs>

            <DialogFooter className="flex-row flex-wrap items-center gap-2 border-t border-border/70 bg-muted/20 px-6 py-3.5">
              <div
                aria-live="polite"
                className="me-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
              >
                <HugeiconsIcon aria-hidden icon={Clock01Icon} className="size-3.5 shrink-0" />
                <span className="shrink-0">{t("next")} ·</span>
                <span className="truncate font-medium text-foreground tabular-nums">
                  {nextRun && !invalidDate ? formatDateTime(nextRun, { locale, timezone }) : "—"}
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => void close()}
              >
                {t("cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={disabled}>
                {t("save")}
              </Button>
            </DialogFooter>
          </form.Form>
        </DialogContent>
      </Dialog>
      {dialog}
    </form.AppForm>
  );
}
