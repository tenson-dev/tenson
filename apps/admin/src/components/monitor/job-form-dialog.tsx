import { useForm, useSelector } from "@tanstack/react-form";
import { validationMessage } from "@workspace/shared";
import {
  CRON_PRESETS,
  isBuiltinLogCleanupJob,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  SCHEDULED_JOB_STATUSES,
  type ScheduledJobStatus,
} from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { Field, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { NumberInput } from "@workspace/ui/components/number-input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Textarea } from "@workspace/ui/components/textarea";
import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useAdminDateTime } from "../../lib/date";
import { isFieldInvalid } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { INTEGER_NUMBER_FORMAT } from "../../lib/sort-order";
import { FormDialog } from "../form-dialog";
import { FormFieldError } from "../form-field-error";
import { TextFormField } from "../text-form-field";
import {
  buildJobFormInitialValues,
  buildJobSubmitBody,
  formatJobPayloadForEditor,
  type JobHandlerDescriptor,
  parseJobPayloadInput,
  type ScheduledJobItem,
} from "./job-form-draft";

export type { JobHandlerDescriptor, ScheduledJobItem };

const jobFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.jobNamePrompt"))
    .max(100, validationMessage("validation.jobNameMax")),
  jobGroup: z
    .string()
    .trim()
    .min(1, validationMessage("validation.jobGroupRequired"))
    .max(50, validationMessage("validation.jobGroupMax")),
  handlerKey: z.string(),
  cronExpression: z
    .string()
    .trim()
    .min(1, validationMessage("validation.cronRequired"))
    .max(100, validationMessage("validation.cronMax")),
  payloadText: z.string().superRefine((raw, ctx) => {
    const parsed = parseJobPayloadInput(raw);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: parsed.error });
    }
  }),
  status: z.enum([SCHEDULED_JOB_STATUSES.ENABLED, SCHEDULED_JOB_STATUSES.PAUSED]),
  retryAttempts: z.number().nullable(),
  timeoutMs: z.number().nullable(),
  remark: z.string().max(500, validationMessage("validation.remarkMax")),
});

export interface JobFormDialogProps {
  open: boolean;
  editing: ScheduledJobItem | null;
  handlers: readonly JobHandlerDescriptor[];
  onOpenChange: (open: boolean) => void;
}

export function JobFormDialog(props: JobFormDialogProps) {
  if (!props.open) return null;
  return <JobFormDialogBody {...props} key={props.editing?.id ?? "create"} />;
}

function JobFormDialogBody({ open, editing, handlers, onOpenChange }: JobFormDialogProps) {
  const t = useTranslations("operations");
  const statusOptions: ReadonlyArray<{ value: ScheduledJobStatus; label: string }> = [
    { value: SCHEDULED_JOB_STATUSES.ENABLED, label: t("enabled") },
    { value: SCHEDULED_JOB_STATUSES.PAUSED, label: t("paused") },
  ];
  const formatDateTime = useAdminDateTime();
  const cronPresets = useTranslations("cronPresets");
  const locale = useLocale();
  const identityLocked = editing !== null && isBuiltinLogCleanupJob(editing);
  const initial = useMemo(
    () => buildJobFormInitialValues(editing, handlers),
    // Initialized once per mount (remounted on open/editing change)
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [payloadDirty, setPayloadDirty] = useState(false);
  const action = useApiAction();

  const form = useForm({
    defaultValues: initial,
    validators: {
      onSubmit: jobFormSchema,
    },
    onSubmit: async ({ value }) => {
      const resolvedHandlerKey =
        value.handlerKey || (!editing ? (handlers[0]?.handlerKey ?? "") : "");
      const resolvedHandler =
        handlers.find((item) => item.handlerKey === resolvedHandlerKey) ?? null;
      const resolvedPayloadText =
        !editing &&
        !payloadDirty &&
        value.payloadText.length === 0 &&
        resolvedHandler?.defaultPayload
          ? formatJobPayloadForEditor(resolvedHandler.defaultPayload)
          : value.payloadText;

      const built = buildJobSubmitBody({
        ...value,
        handlerKey: resolvedHandlerKey,
        payloadText: resolvedPayloadText,
      });
      if (!built.ok) {
        return;
      }

      const actionOptions = {
        invalidateKeys: INVALIDATE_SCOPES.jobs,
        onSuccess: () => onOpenChange(false),
      };

      if (editing) {
        await action.run(
          (api) =>
            api.PATCH("/api/monitor/jobs/{id}", {
              params: { path: { id: editing.id } },
              body: built.body,
            }),
          {
            ...actionOptions,
            fallbackError: t("updateScheduledJobFailed"),
            successMessage: t("scheduledJobUpdated"),
          },
        );
        return;
      }

      await action.run((api) => api.POST("/api/monitor/jobs", { body: built.body }), {
        ...actionOptions,
        fallbackError: t("createScheduledJobFailed"),
        successMessage: t("scheduledJobCreated"),
      });
    },
  });

  const handlerKey = useSelector(form.store, (state) => state.values.handlerKey);
  const cronExpression = useSelector(form.store, (state) => state.values.cronExpression);

  // Derive default handler when the dialog was opened before `handlersQuery` resolved.
  const effectiveHandlerKey = handlerKey || (!editing ? (handlers[0]?.handlerKey ?? "") : "");

  const handlerSelectItems = useMemo(
    () =>
      handlers.map((item) => ({
        value: item.handlerKey,
        label: `${item.name} (${item.handlerKey})`,
      })),
    [handlers],
  );

  const selectedHandler = useMemo(
    () => handlers.find((item) => item.handlerKey === effectiveHandlerKey) ?? null,
    [handlers, effectiveHandlerKey],
  );

  const trimmedCron = cronExpression.trim();
  const [debouncedCron, setDebouncedCron] = useState(trimmedCron);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedCron(trimmedCron);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [trimmedCron]);

  const cronPreviewQuery = $api.useQuery(
    "get",
    "/api/monitor/jobs/cron-preview",
    {
      headers: { "accept-language": locale },
      params: {
        query: {
          expression: debouncedCron,
          count: 5,
        },
      },
    },
    {
      enabled: open && debouncedCron.length > 0,
    },
  );

  const handleSelectHandler = (nextKey: string | null) => {
    if (!nextKey) return;
    form.setFieldValue("handlerKey", nextKey);
    if (!editing) {
      const target = handlers.find((item) => item.handlerKey === nextKey);
      form.setFieldValue("payloadText", formatJobPayloadForEditor(target?.defaultPayload ?? null));
      setPayloadDirty(false);
    }
  };

  const cronPreview = cronPreviewQuery.data;

  return (
    <FormDialog
      contentClassName="sm:max-w-2xl"
      description={identityLocked ? t("builtinJobIdentity") : t("registeredJobHandlers")}
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitDisabled={!effectiveHandlerKey || (cronPreview !== undefined && !cronPreview.valid)}
      submitLabel={editing ? t("saveChanges") : t("createJob")}
      title={editing ? t("editScheduledJob") : t("addScheduledJob")}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <form.Field name="name">
          {(field) => (
            <TextFormField
              field={field}
              label={t("jobName")}
              labelClassName="text-xs"
              required={!identityLocked}
              className="text-xs"
              disabled={identityLocked}
              id="job-name"
              maxLength={100}
              placeholder={t("jobNameExample")}
            />
          )}
        </form.Field>

        <form.Field name="jobGroup">
          {(field) => (
            <TextFormField
              field={field}
              label={t("jobGroup")}
              labelClassName="text-xs"
              required={!identityLocked}
              className="font-mono text-xs"
              disabled={identityLocked}
              id="job-group"
              maxLength={50}
              placeholder="default"
            />
          )}
        </form.Field>
      </div>

      <Field className="gap-1.5">
        <FieldLabel className="text-xs" htmlFor="job-handler" required={!identityLocked}>
          {t("registeredHandler")}
        </FieldLabel>
        <Select
          disabled={identityLocked}
          items={handlerSelectItems}
          onValueChange={handleSelectHandler}
          value={effectiveHandlerKey}
        >
          <SelectTrigger className="w-full text-xs" id="job-handler" size="sm">
            <SelectValue placeholder={t("selectJobHandler")} />
          </SelectTrigger>
          <SelectContent>
            {handlerSelectItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selectedHandler ? (
          <p className="text-[11px] text-muted-foreground">{selectedHandler.description}</p>
        ) : null}
      </Field>

      <form.Field name="cronExpression">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-2" data-invalid={invalid || undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel className="text-xs" htmlFor="job-cron" required>
                  {t("cronExpressionUtc")}
                </FieldLabel>
                {trimmedCron && cronPreview ? (
                  <DictBadge variant={cronPreview.valid ? "success" : "destructive"}>
                    {cronPreview.valid ? t("cronValid") : t("cronInvalid")}
                  </DictBadge>
                ) : null}
              </div>

              <Input
                aria-invalid={invalid || undefined}
                className="font-mono text-xs"
                id="job-cron"
                maxLength={100}
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="*/5 * * * *"
                value={field.state.value}
              />
              {invalid ? (
                <FormFieldError
                  className="text-xs"
                  errors={field.state.meta.errors}
                  value={field.state.value}
                />
              ) : null}

              <div className="flex flex-wrap gap-1.5">
                {CRON_PRESETS.map((preset) => (
                  <Button
                    key={preset.expression}
                    onClick={() => field.handleChange(preset.expression)}
                    size="xs"
                    title={`${cronPresets(`${preset.expression}.description`)} (${preset.expression})`}
                    type="button"
                    variant={trimmedCron === preset.expression ? "default" : "outline"}
                  >
                    {cronPresets(`${preset.expression}.label`)}
                  </Button>
                ))}
              </div>

              {cronPreview ? (
                cronPreview.valid ? (
                  <div className="rounded-lg border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                    <div className="font-medium text-foreground">
                      {t("cronPreviewRuns", { count: cronPreview.nextRuns.length })}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono">
                      {cronPreview.nextRuns.map((iso) => (
                        <span key={iso}>{formatDateTime(iso)}</span>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-destructive">{cronPreview.error}</p>
                )
              ) : null}
            </Field>
          );
        }}
      </form.Field>

      <form.Field name="payloadText">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          const effectivePayloadText =
            !editing &&
            !payloadDirty &&
            field.state.value.length === 0 &&
            selectedHandler?.defaultPayload
              ? formatJobPayloadForEditor(selectedHandler.defaultPayload)
              : field.state.value;

          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel className="text-xs" htmlFor="job-payload">
                  {t("jobPayloadJson")}
                </FieldLabel>
                {selectedHandler?.defaultPayload ? (
                  <Button
                    onClick={() => {
                      field.handleChange(formatJobPayloadForEditor(selectedHandler.defaultPayload));
                      setPayloadDirty(true);
                    }}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    {t("insertDefaultPayload")}
                  </Button>
                ) : null}
              </div>
              <Textarea
                aria-invalid={invalid || undefined}
                className="min-h-24 p-2.5 font-mono text-xs"
                id="job-payload"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value);
                  setPayloadDirty(true);
                }}
                placeholder={selectedHandler?.payloadHint ?? "{}"}
                value={effectivePayloadText}
              />
              {invalid ? (
                <FormFieldError
                  className="text-xs"
                  errors={field.state.meta.errors}
                  value={field.state.value}
                />
              ) : null}
            </Field>
          );
        }}
      </form.Field>

      <div className="grid gap-4 sm:grid-cols-3">
        <form.Field name="status">
          {(field) => (
            <Field className="gap-1.5">
              <FieldTitle className="text-xs" id="job-status-label">
                {t("scheduleStatus")}
              </FieldTitle>
              <SegmentedControl<ScheduledJobStatus>
                aria-labelledby="job-status-label"
                fullWidth
                onValueChange={(next) => {
                  if (next) field.handleChange(next);
                }}
                size="sm"
                value={field.state.value}
              >
                <SegmentedControlIndicator />
                {statusOptions.map((item) => (
                  <SegmentedControlItem key={item.value} value={item.value}>
                    {item.label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </Field>
          )}
        </form.Field>

        <form.Field name="retryAttempts">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel className="text-xs" htmlFor="job-retry-attempts">
                {t("jobRetryLimit", { max: MAX_JOB_RETRY_ATTEMPTS })}
              </FieldLabel>
              <NumberInput
                controls="stacked"
                format={INTEGER_NUMBER_FORMAT}
                inputId="job-retry-attempts"
                max={MAX_JOB_RETRY_ATTEMPTS}
                min={1}
                onValueChange={(next) => field.handleChange(next)}
                size="sm"
                value={field.state.value}
              />
            </Field>
          )}
        </form.Field>

        <form.Field name="timeoutMs">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel className="text-xs" htmlFor="job-timeout-ms">
                {t("jobTimeoutMs")}
              </FieldLabel>
              <NumberInput
                controls="stacked"
                format={INTEGER_NUMBER_FORMAT}
                inputId="job-timeout-ms"
                max={MAX_JOB_TIMEOUT_MS}
                min={MIN_JOB_TIMEOUT_MS}
                onValueChange={(next) => field.handleChange(next)}
                placeholder={t("jobTimeoutExample")}
                size="sm"
                step={1000}
                value={field.state.value}
              />
            </Field>
          )}
        </form.Field>
      </div>

      <form.Field name="remark">
        {(field) => (
          <TextFormField
            field={field}
            label={t("jobNotes")}
            labelClassName="text-xs"
            control={Textarea}
            className="min-h-16 p-2.5 text-xs"
            id="job-remark"
            maxLength={500}
            placeholder={t("jobNotesPlaceholder")}
          />
        )}
      </form.Field>
    </FormDialog>
  );
}
