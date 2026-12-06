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

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { formatDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { INTEGER_NUMBER_FORMAT, useSyncedNumberInput } from "../../lib/sort-order";
import { FormDialog } from "../form-dialog";
import {
  buildJobFormInitialValues,
  buildJobSubmitBody,
  formatJobPayloadForEditor,
  type JobHandlerDescriptor,
  type ScheduledJobItem,
} from "./job-form-draft";

export type { JobHandlerDescriptor, ScheduledJobItem };

const STATUS_SELECT_ITEMS: Array<{ value: ScheduledJobStatus; label: string }> = [
  { value: SCHEDULED_JOB_STATUSES.ENABLED, label: "启用（立即同步调度）" },
  { value: SCHEDULED_JOB_STATUSES.PAUSED, label: "暂停（仅保存配置）" },
];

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

  const [name, setName] = useState(initial.name);
  const [jobGroup, setJobGroup] = useState(initial.jobGroup);
  const [handlerKey, setHandlerKey] = useState(initial.handlerKey);
  const [cronExpression, setCronExpression] = useState(initial.cronExpression);
  const [payloadText, setPayloadText] = useState(initial.payloadText);
  const [payloadDirty, setPayloadDirty] = useState(false);
  const [payloadError, setPayloadError] = useState<string | null>(null);
  const [status, setStatus] = useState<ScheduledJobStatus>(initial.status);
  const retryAttempts = useSyncedNumberInput(initial.retryAttempts);
  const timeoutMs = useSyncedNumberInput(initial.timeoutMs);
  const [remark, setRemark] = useState(initial.remark);

  const action = useApiAction();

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

  const effectivePayloadText =
    !editing && !payloadDirty && payloadText.length === 0 && selectedHandler?.defaultPayload
      ? formatJobPayloadForEditor(selectedHandler.defaultPayload)
      : payloadText;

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
    setHandlerKey(nextKey);
    if (!editing) {
      const target = handlers.find((item) => item.handlerKey === nextKey);
      setPayloadText(formatJobPayloadForEditor(target?.defaultPayload ?? null));
      setPayloadDirty(false);
      setPayloadError(null);
    }
  };

  const handleSubmit = async () => {
    const built = buildJobSubmitBody({
      name,
      jobGroup,
      handlerKey: effectiveHandlerKey,
      cronExpression,
      payloadText: effectivePayloadText,
      status,
      retryAttempts: retryAttempts.latestRef.current,
      timeoutMs: timeoutMs.latestRef.current,
      remark,
    });
    if (!built.ok) {
      setPayloadError(built.payloadError);
      return;
    }
    setPayloadError(null);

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
  };

  const cronPreview = cronPreviewQuery.data;

  return (
    <FormDialog
      contentClassName="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
      description="仅允许选择后端白名单注册的处理器；保存后无需重启服务即可实时同步至 BullMQ 调度器。"
      onOpenChange={onOpenChange}
      onSubmit={handleSubmit}
      open={open}
      pending={action.pending}
      submitDisabled={!effectiveHandlerKey || (cronPreview !== undefined && !cronPreview.valid)}
      submitLabel={editing ? "保存修改" : "创建任务"}
      title={editing ? "编辑定时任务" : "新增定时任务"}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="text-xs font-medium" htmlFor="job-name">
            任务名称 *
          </label>
          <Input
            className="text-xs"
            id="job-name"
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如 系统依赖健康巡检"
            required
            value={name}
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium" htmlFor="job-group">
            任务分组 *
          </label>
          <Input
            className="font-mono text-xs"
            id="job-group"
            maxLength={50}
            onChange={(event) => setJobGroup(event.target.value)}
            placeholder="default"
            required
            value={jobGroup}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="text-xs font-medium" htmlFor="job-handler">
          白名单处理器 *
        </label>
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
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium" htmlFor="job-cron">
            Cron 表达式（UTC）*
          </label>
          {trimmedCron && cronPreview ? (
            <DictBadge variant={cronPreview.valid ? "success" : "destructive"}>
              {cronPreview.valid ? "表达式有效" : "表达式无效"}
            </DictBadge>
          ) : null}
        </div>

        <Input
          className="font-mono text-xs"
          id="job-cron"
          maxLength={100}
          onChange={(event) => setCronExpression(event.target.value)}
          placeholder="*/5 * * * *"
          required
          value={cronExpression}
        />

        <div className="flex flex-wrap gap-1.5">
          {CRON_PRESETS.map((preset) => (
            <Button
              key={preset.expression}
              onClick={() => setCronExpression(preset.expression)}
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
                最近 {cronPreview.nextRuns.length} 次预计触发时间（按 UTC 解析，本地时区展示）：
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
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium" htmlFor="job-payload">
            JSON 参数载荷（可选）
          </label>
          {selectedHandler?.defaultPayload ? (
            <Button
              onClick={() => {
                setPayloadText(formatJobPayloadForEditor(selectedHandler.defaultPayload));
                setPayloadDirty(true);
                setPayloadError(null);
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
          className="min-h-24 p-2.5 font-mono text-xs"
          id="job-payload"
          onChange={(event) => {
            setPayloadText(event.target.value);
            setPayloadDirty(true);
            setPayloadError(null);
          }}
          placeholder={selectedHandler?.payloadHint ?? "{}"}
          value={effectivePayloadText}
        />
        {payloadError ? <p className="text-xs text-destructive">{payloadError}</p> : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <label className="text-xs font-medium" htmlFor="job-status">
            调度状态
          </label>
          <Select
            items={STATUS_SELECT_ITEMS}
            onValueChange={(next) => {
              if (
                next === SCHEDULED_JOB_STATUSES.ENABLED ||
                next === SCHEDULED_JOB_STATUSES.PAUSED
              ) {
                setStatus(next);
              }
            }}
            value={status}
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
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium" htmlFor="job-retry-attempts">
            最大重试次数 (1–{MAX_JOB_RETRY_ATTEMPTS})
          </label>
          <NumberInput
            controls="stacked"
            format={INTEGER_NUMBER_FORMAT}
            inputId="job-retry-attempts"
            max={MAX_JOB_RETRY_ATTEMPTS}
            min={1}
            onValueChange={retryAttempts.onValueChange}
            size="sm"
            value={retryAttempts.value}
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium" htmlFor="job-timeout-ms">
            单次超时（毫秒，可选）
          </label>
          <NumberInput
            controls="stacked"
            format={INTEGER_NUMBER_FORMAT}
            inputId="job-timeout-ms"
            max={MAX_JOB_TIMEOUT_MS}
            min={MIN_JOB_TIMEOUT_MS}
            onValueChange={timeoutMs.onValueChange}
            placeholder="例如 60000"
            size="sm"
            step={1000}
            value={timeoutMs.value}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="text-xs font-medium" htmlFor="job-remark">
          备注说明
        </label>
        <Textarea
          className="min-h-16 p-2.5 text-xs"
          id="job-remark"
          maxLength={500}
          onChange={(event) => setRemark(event.target.value)}
          placeholder="补充任务用途、值班注意事项等"
          value={remark}
        />
      </div>
    </FormDialog>
  );
}
