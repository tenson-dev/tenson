import type { ApiComponents } from "@workspace/api-client";
import {
  CRON_PRESETS,
  DEFAULT_JOB_GROUP,
  DEFAULT_JOB_RETRY_ATTEMPTS,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  SCHEDULED_JOB_STATUSES,
  type ScheduledJobStatus,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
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
import { type SubmitEvent, useMemo, useState } from "react";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { formatDateTime } from "../../lib/date";
import { formatJobPayloadForEditor, parseJobPayloadInput } from "../../lib/job-payload";
import { INTEGER_NUMBER_FORMAT } from "../../lib/sort-order";

export type ScheduledJobItem = ApiComponents["schemas"]["ScheduledJobItem"];
export type JobHandlerDescriptor = ApiComponents["schemas"]["JobHandlerDescriptor"];

export const SCHEDULED_JOBS_INVALIDATE_KEYS = [["get", "/api/monitor/jobs"]] as const;

const STATUS_SELECT_ITEMS: Array<{ value: ScheduledJobStatus; label: string }> = [
  { value: SCHEDULED_JOB_STATUSES.ENABLED, label: "启用（立即同步调度）" },
  { value: SCHEDULED_JOB_STATUSES.PAUSED, label: "暂停（仅保存配置）" },
];

export function JobFormDialog({
  open,
  editing,
  handlers,
  onOpenChange,
}: {
  open: boolean;
  editing: ScheduledJobItem | null;
  handlers: readonly JobHandlerDescriptor[];
  onOpenChange: (open: boolean) => void;
}) {
  const defaultHandler = handlers[0] ?? null;

  const [name, setName] = useState(editing?.name ?? "");
  const [jobGroup, setJobGroup] = useState(editing?.jobGroup ?? DEFAULT_JOB_GROUP);
  const [handlerKey, setHandlerKey] = useState(
    editing?.handlerKey ?? defaultHandler?.handlerKey ?? "",
  );
  const [cronExpression, setCronExpression] = useState(
    editing?.cronExpression ?? CRON_PRESETS[1]?.expression ?? "*/5 * * * *",
  );
  const [payloadText, setPayloadText] = useState(
    editing
      ? formatJobPayloadForEditor(editing.payload)
      : formatJobPayloadForEditor(defaultHandler?.defaultPayload ?? null),
  );
  const [payloadError, setPayloadError] = useState<string | null>(null);
  const [status, setStatus] = useState<ScheduledJobStatus>(
    editing?.status ?? SCHEDULED_JOB_STATUSES.ENABLED,
  );
  const [retryAttempts, setRetryAttempts] = useState<number>(
    editing?.retryAttempts ?? DEFAULT_JOB_RETRY_ATTEMPTS,
  );
  const [timeoutMs, setTimeoutMs] = useState<number | null>(editing?.timeoutMs ?? 60_000);
  const [remark, setRemark] = useState(editing?.remark ?? "");

  const action = useApiAction();

  const handlerSelectItems = useMemo(
    () =>
      handlers.map((item) => ({
        value: item.handlerKey,
        label: `${item.name} (${item.handlerKey})`,
      })),
    [handlers],
  );

  const selectedHandler = useMemo(
    () => handlers.find((item) => item.handlerKey === handlerKey) ?? null,
    [handlers, handlerKey],
  );

  const trimmedCron = cronExpression.trim();
  const cronPreviewQuery = $api.useQuery(
    "get",
    "/api/monitor/jobs/cron-preview",
    {
      params: {
        query: {
          expression: trimmedCron,
          count: 3,
        },
      },
    },
    {
      enabled: open && trimmedCron.length > 0,
    },
  );

  const handleSelectHandler = (nextKey: string | null) => {
    if (!nextKey) return;
    setHandlerKey(nextKey);
    if (!editing) {
      const target = handlers.find((item) => item.handlerKey === nextKey);
      setPayloadText(formatJobPayloadForEditor(target?.defaultPayload ?? null));
      setPayloadError(null);
    }
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedPayload = parseJobPayloadInput(payloadText);
    if (!parsedPayload.ok) {
      setPayloadError(parsedPayload.error);
      return;
    }
    setPayloadError(null);

    const normalizedRetry = Math.min(
      MAX_JOB_RETRY_ATTEMPTS,
      Math.max(1, Math.round(retryAttempts || DEFAULT_JOB_RETRY_ATTEMPTS)),
    );
    const normalizedTimeout =
      timeoutMs !== null && Number.isFinite(timeoutMs)
        ? Math.min(MAX_JOB_TIMEOUT_MS, Math.max(MIN_JOB_TIMEOUT_MS, Math.round(timeoutMs)))
        : null;

    if (editing) {
      await action.run(
        (api) =>
          api.PATCH("/api/monitor/jobs/{id}", {
            params: { path: { id: editing.id } },
            body: {
              name: name.trim(),
              jobGroup: jobGroup.trim() || DEFAULT_JOB_GROUP,
              handlerKey,
              cronExpression: trimmedCron,
              payload: parsedPayload.value,
              status,
              retryAttempts: normalizedRetry,
              timeoutMs: normalizedTimeout,
              remark: remark.trim() || null,
            },
          }),
        {
          fallbackError: "更新定时任务失败",
          successMessage: "定时任务已更新并同步至 BullMQ 调度器",
          invalidateKeys: SCHEDULED_JOBS_INVALIDATE_KEYS,
          onSuccess: () => onOpenChange(false),
        },
      );
      return;
    }

    await action.run(
      (api) =>
        api.POST("/api/monitor/jobs", {
          body: {
            name: name.trim(),
            jobGroup: jobGroup.trim() || DEFAULT_JOB_GROUP,
            handlerKey,
            cronExpression: trimmedCron,
            payload: parsedPayload.value,
            status,
            retryAttempts: normalizedRetry,
            timeoutMs: normalizedTimeout,
            remark: remark.trim() || null,
          },
        }),
      {
        fallbackError: "创建定时任务失败",
        successMessage: "定时任务创建成功并已同步调度",
        invalidateKeys: SCHEDULED_JOBS_INVALIDATE_KEYS,
        onSuccess: () => onOpenChange(false),
      },
    );
  };

  const cronPreview = cronPreviewQuery.data;

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && action.pending) return;
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? "编辑定时任务" : "新增定时任务"}</DialogTitle>
          <DialogDescription>
            仅允许选择后端白名单注册的处理器；保存后无需重启服务即可实时同步至 BullMQ 调度器。
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium" htmlFor="job-name">
                任务名称 *
              </label>
              <Input
                className="border-input bg-background text-xs"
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
                className="border-input bg-background font-mono text-xs"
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
              value={handlerKey}
            >
              <SelectTrigger
                className="w-full border-input bg-background text-xs"
                id="job-handler"
                size="sm"
              >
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
              className="border-input bg-background font-mono text-xs"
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
              className="min-h-24 border-input bg-background p-2.5 font-mono text-xs"
              id="job-payload"
              onChange={(event) => {
                setPayloadText(event.target.value);
                setPayloadError(null);
              }}
              placeholder={selectedHandler?.payloadHint ?? "{}"}
              value={payloadText}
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
                <SelectTrigger
                  className="w-full border-input bg-background text-xs"
                  id="job-status"
                  size="sm"
                >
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
                onValueChange={(val) => setRetryAttempts(val ?? DEFAULT_JOB_RETRY_ATTEMPTS)}
                size="sm"
                value={retryAttempts}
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
                onValueChange={(val) => setTimeoutMs(val)}
                placeholder="例如 60000"
                size="sm"
                step={1000}
                value={timeoutMs}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="job-remark">
              备注说明
            </label>
            <Textarea
              className="min-h-16 border-input bg-background p-2.5 text-xs"
              id="job-remark"
              maxLength={500}
              onChange={(event) => setRemark(event.target.value)}
              placeholder="补充任务用途、值班注意事项等"
              value={remark}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              disabled={action.pending}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button
              disabled={
                action.pending || !handlerKey || (cronPreview !== undefined && !cronPreview.valid)
              }
              size="sm"
              type="submit"
            >
              {action.pending ? "提交中..." : editing ? "保存并同步调度" : "创建并同步调度"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
