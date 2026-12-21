import { LiteDebouncer } from "@tanstack/pacer-lite";
import { useSelector } from "@tanstack/react-form";
import {
  AGENT_JOB_HANDLER,
  CRON_PRESETS,
  isBuiltinLogCleanupJob,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  SCHEDULED_JOB_STATUSES,
  type ScheduledJobStatus,
} from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { INTEGER_NUMBER_FORMAT } from "../../lib/sort-order";
import { changedFields, useDialogFormAction } from "../admin-form";
import { AgentJobFields } from "./agent-job-fields";
import {
  type JobHandlerDescriptor,
  type ScheduledJobItem,
  buildJobFormInitialValues,
  buildJobSubmitBody,
  useJobFormDraft,
} from "./job-form-draft";

export type { JobHandlerDescriptor, ScheduledJobItem };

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
  const identityLocked = editing !== null && isBuiltinLogCleanupJob(editing);
  const action = useDialogFormAction(() => onOpenChange(false));
  const { form, handlerKey, selectedHandler, selectHandler, insertDefaultPayload } =
    useJobFormDraft(editing, handlers, async (body) => {
      const actionOptions = { invalidateKeys: INVALIDATE_SCOPES.jobs };
      if (editing) {
        const initial = buildJobFormInitialValues(editing, handlers);
        const patch = changedFields(buildJobSubmitBody(initial), body);
        if (!Object.keys(patch).length) return onOpenChange(false);
        await action.run(
          (api) =>
            api.PATCH("/api/monitor/jobs/{id}", {
              params: { path: { id: editing.id } },
              body: patch,
            }),
          {
            ...actionOptions,
            fallbackError: t("updateScheduledJobFailed"),
            successMessage: t("scheduledJobUpdated"),
          },
        );
        return;
      }
      await action.run((api) => api.POST("/api/monitor/jobs", { body }), {
        ...actionOptions,
        fallbackError: t("createScheduledJobFailed"),
        successMessage: t("scheduledJobCreated"),
      });
    });
  const cronExpression = useSelector(form.store, (state) => state.values.cronExpression);
  const handlerSelectItems = handlers.map((item) => ({
    value: item.handlerKey,
    label: `${item.name} (${item.handlerKey})`,
  }));

  const trimmedCron = cronExpression.trim();
  const [debouncedCron, setDebouncedCron] = useState(trimmedCron);

  const previewDelay = useMemo(() => new LiteDebouncer(setDebouncedCron, { wait: 250 }), []);
  useEffect(() => {
    previewDelay.maybeExecute(trimmedCron);
    return previewDelay.cancel;
  }, [trimmedCron, previewDelay]);

  const cronPreviewQuery = $api.useQuery(
    "get",
    "/api/monitor/jobs/cron-preview",
    {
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

  const cronPreview = cronPreviewQuery.data;

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-2xl"
        description={identityLocked ? t("builtinJobIdentity") : t("registeredJobHandlers")}
        onOpenChange={onOpenChange}
        open={open}
        submitDisabled={!handlerKey || (cronPreview !== undefined && !cronPreview.valid)}
        submitLabel={editing ? t("saveChanges") : t("createJob")}
        title={editing ? t("editScheduledJob") : t("addScheduledJob")}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <form.AppField name="name">
            {(field) => (
              <field.Text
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
          </form.AppField>

          <form.AppField name="jobGroup">
            {(field) => (
              <field.Text
                label={t("jobGroup")}
                labelClassName="text-xs"
                required={!identityLocked}
                className="font-mono text-xs"
                disabled={identityLocked}
                id="job-group"
                maxLength={50}
                placeholder={t("jobGroupExample")}
              />
            )}
          </form.AppField>
        </div>

        <form.AppField name="handlerKey">
          {(field) => (
            <field.Select
              id="job-handler"
              label={t("registeredHandler")}
              labelClassName="text-xs"
              className="text-xs"
              description={selectedHandler?.description}
              descriptionClassName="text-[11px]"
              disabled={identityLocked}
              items={handlerSelectItems}
              onValueChange={selectHandler}
              placeholder={t("selectJobHandler")}
              required={!identityLocked}
              size="sm"
            />
          )}
        </form.AppField>

        <form.AppField name="cronExpression">
          {(field) => (
            <field.Text
              id="job-cron"
              label={t("cronExpressionUtc")}
              labelClassName="text-xs"
              fieldClassName="gap-2"
              labelAction={
                trimmedCron && cronPreview ? (
                  <DictBadge variant={cronPreview.valid ? "success" : "destructive"}>
                    {cronPreview.valid ? t("cronValid") : t("cronInvalid")}
                  </DictBadge>
                ) : undefined
              }
              className="font-mono text-xs"
              maxLength={100}
              placeholder={t("cronExpressionExample")}
              required
            >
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
            </field.Text>
          )}
        </form.AppField>

        {handlerKey === AGENT_JOB_HANDLER ? (
          <AgentJobFields form={form} />
        ) : (
          <form.AppField name="payloadText">
            {(field) => (
              <field.JsonEditor
                expectObject
                id="job-payload"
                label={t("jobPayloadJson")}
                labelClassName="text-xs"
                labelAction={
                  selectedHandler?.defaultPayload ? (
                    <Button
                      onClick={() => insertDefaultPayload(selectedHandler.defaultPayload)}
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      {t("insertDefaultPayload")}
                    </Button>
                  ) : undefined
                }
                placeholder={selectedHandler?.payloadHint ?? "{}"}
                rows={5}
              />
            )}
          </form.AppField>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <form.AppField name="status">
            {(field) => (
              <field.Segmented
                id="job-status"
                label={t("scheduleStatus")}
                labelClassName="text-xs"
                fullWidth
                items={statusOptions}
                size="sm"
              />
            )}
          </form.AppField>

          <form.AppField name="retryAttempts">
            {(field) => (
              <field.Number
                label={t("jobRetryLimit", { max: MAX_JOB_RETRY_ATTEMPTS })}
                labelClassName="text-xs"
                controls="stacked"
                format={INTEGER_NUMBER_FORMAT}
                id="job-retry-attempts"
                max={MAX_JOB_RETRY_ATTEMPTS}
                min={1}
                size="sm"
              />
            )}
          </form.AppField>

          <form.AppField name="timeoutMs">
            {(field) => (
              <field.Number
                label={t("jobTimeoutMs")}
                labelClassName="text-xs"
                controls="stacked"
                format={INTEGER_NUMBER_FORMAT}
                id="job-timeout-ms"
                max={MAX_JOB_TIMEOUT_MS}
                min={MIN_JOB_TIMEOUT_MS}
                placeholder={t("jobTimeoutExample")}
                size="sm"
                step={1000}
              />
            )}
          </form.AppField>
        </div>

        <form.AppField name="remark">
          {(field) => (
            <field.Textarea
              label={t("jobNotes")}
              labelClassName="text-xs"
              className="min-h-16 p-2.5 text-xs"
              id="job-remark"
              maxLength={500}
              placeholder={t("jobNotesPlaceholder")}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
