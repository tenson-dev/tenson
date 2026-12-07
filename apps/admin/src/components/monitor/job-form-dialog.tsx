import { useForm, useSelector } from "@tanstack/react-form";
import {
  CRON_PRESETS,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  SCHEDULED_JOB_STATUSES,
  type ScheduledJobStatus,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { Field, FieldError, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { NumberInput } from "@workspace/ui/components/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Textarea } from "@workspace/ui/components/textarea";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { formatDateTime } from "../../lib/date";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { INTEGER_NUMBER_FORMAT } from "../../lib/sort-order";
import { FormDialog } from "../form-dialog";
import {
  buildJobFormInitialValues,
  buildJobSubmitBody,
  formatJobPayloadForEditor,
  type JobHandlerDescriptor,
  parseJobPayloadInput,
  type ScheduledJobItem,
} from "./job-form-draft";

export type { JobHandlerDescriptor, ScheduledJobItem };

const STATUS_SELECT_ITEMS: Array<{ value: ScheduledJobStatus; label: string }> = [
  { value: SCHEDULED_JOB_STATUSES.ENABLED, label: "启用（立即同步调度）" },
  { value: SCHEDULED_JOB_STATUSES.PAUSED, label: "暂停（仅保存配置）" },
];

const jobFormSchema = z.object({
  name: z.string().trim().min(1, "请输入任务名称").max(100, "任务名称不能超过 100 个字符"),
  jobGroup: z.string().trim().min(1, "请输入任务分组").max(50, "任务分组不能超过 50 个字符"),
  handlerKey: z.string(),
  cronExpression: z
    .string()
    .trim()
    .min(1, "请输入 Cron 表达式")
    .max(100, "Cron 表达式不能超过 100 个字符"),
  payloadText: z.string().superRefine((raw, ctx) => {
    const parsed = parseJobPayloadInput(raw);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: parsed.error });
    }
  }),
  status: z.enum([SCHEDULED_JOB_STATUSES.ENABLED, SCHEDULED_JOB_STATUSES.PAUSED]),
  retryAttempts: z.number().nullable(),
  timeoutMs: z.number().nullable(),
  remark: z.string().max(500, "备注不能超过 500 个字符"),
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
            fallbackError: "更新定时任务失败",
            successMessage: "定时任务已更新并同步至 BullMQ 调度器",
          },
        );
        return;
      }

      await action.run((api) => api.POST("/api/monitor/jobs", { body: built.body }), {
        ...actionOptions,
        fallbackError: "创建定时任务失败",
        successMessage: "定时任务创建成功并已同步调度",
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
      params: {
        query: {
          expression: debouncedCron,
          count: 3,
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
      contentClassName="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
      description="仅允许选择后端白名单注册的处理器；保存后无需重启服务即可实时同步至 BullMQ 调度器。"
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitDisabled={!effectiveHandlerKey || (cronPreview !== undefined && !cronPreview.valid)}
      submitLabel={editing ? "保存修改" : "创建任务"}
      title={editing ? "编辑定时任务" : "新增定时任务"}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <form.Field name="name">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel className="text-xs" htmlFor="job-name">
                  任务名称 *
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  className="text-xs"
                  id="job-name"
                  maxLength={100}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如 系统依赖健康巡检"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="jobGroup">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel className="text-xs" htmlFor="job-group">
                  任务分组 *
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  className="font-mono text-xs"
                  id="job-group"
                  maxLength={50}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="default"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>
      </div>

      <Field className="gap-1.5">
        <FieldLabel className="text-xs" htmlFor="job-handler">
          白名单处理器 *
        </FieldLabel>
        <Select
          items={handlerSelectItems}
          onValueChange={handleSelectHandler}
          value={effectiveHandlerKey}
        >
          <SelectTrigger className="w-full text-xs" id="job-handler" size="sm">
            <SelectValue placeholder="请选择受信任的处理器" />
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
                <FieldLabel className="text-xs" htmlFor="job-cron">
                  Cron 表达式（UTC）*
                </FieldLabel>
                {trimmedCron && cronPreview ? (
                  <DictBadge variant={cronPreview.valid ? "success" : "destructive"}>
                    {cronPreview.valid ? "表达式有效" : "表达式无效"}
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
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}

              <div className="flex flex-wrap gap-1.5">
                {CRON_PRESETS.map((preset) => (
                  <Button
                    key={preset.expression}
                    onClick={() => field.handleChange(preset.expression)}
                    size="xs"
                    title={`${preset.description} (${preset.expression})`}
                    type="button"
                    variant={trimmedCron === preset.expression ? "default" : "outline"}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>

              {cronPreview ? (
                cronPreview.valid ? (
                  <div className="rounded-lg border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                    <div className="font-medium text-foreground">
                      最近 {cronPreview.nextRuns.length} 次预计触发时间（按 UTC
                      解析，本地时区展示）：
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
                  JSON 参数载荷（可选）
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
                    填入默认参数模板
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
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>

      <div className="grid gap-4 sm:grid-cols-3">
        <form.Field name="status">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel className="text-xs" htmlFor="job-status">
                调度状态
              </FieldLabel>
              <Select
                items={STATUS_SELECT_ITEMS}
                onValueChange={(next) => {
                  if (
                    next === SCHEDULED_JOB_STATUSES.ENABLED ||
                    next === SCHEDULED_JOB_STATUSES.PAUSED
                  ) {
                    field.handleChange(next);
                  }
                }}
                value={field.state.value}
              >
                <SelectTrigger className="w-full text-xs" id="job-status" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_SELECT_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
        </form.Field>

        <form.Field name="retryAttempts">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel className="text-xs" htmlFor="job-retry-attempts">
                最大重试次数 (1–{MAX_JOB_RETRY_ATTEMPTS})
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
                单次超时（毫秒，可选）
              </FieldLabel>
              <NumberInput
                controls="stacked"
                format={INTEGER_NUMBER_FORMAT}
                inputId="job-timeout-ms"
                max={MAX_JOB_TIMEOUT_MS}
                min={MIN_JOB_TIMEOUT_MS}
                onValueChange={(next) => field.handleChange(next)}
                placeholder="例如 60000"
                size="sm"
                step={1000}
                value={field.state.value}
              />
            </Field>
          )}
        </form.Field>
      </div>

      <form.Field name="remark">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldLabel className="text-xs" htmlFor="job-remark">
                备注说明
              </FieldLabel>
              <Textarea
                aria-invalid={invalid || undefined}
                className="min-h-16 p-2.5 text-xs"
                id="job-remark"
                maxLength={500}
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="补充任务用途、值班注意事项等"
                value={field.state.value}
              />
              {invalid ? (
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>
    </FormDialog>
  );
}
