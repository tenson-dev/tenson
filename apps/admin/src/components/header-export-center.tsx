import { Download04Icon, FileExportIcon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { EXPORT_JOB_STATUSES, type ExportJobStatus } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { DictBadge, type DictBadgeVariant } from "@workspace/ui/components/dict-badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { $api, apiFetchClient } from "../lib/api";
import { formatDateTime } from "../lib/date";
import { QueryErrorAlert } from "./query-error-alert";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const BIZ_TYPE_LABELS: Record<string, string> = {
  users: "用户列表",
};

export function getExportStatusBadge(status: ExportJobStatus): {
  label: string;
  variant: DictBadgeVariant;
} {
  switch (status) {
    case EXPORT_JOB_STATUSES.PENDING:
      return { label: "排队中", variant: "warning" };
    case EXPORT_JOB_STATUSES.PROCESSING:
      return { label: "生成中", variant: "info" };
    case EXPORT_JOB_STATUSES.COMPLETED:
      return { label: "已完成", variant: "success" };
    case EXPORT_JOB_STATUSES.FAILED:
      return { label: "已失败", variant: "destructive" };
    case EXPORT_JOB_STATUSES.EXPIRED:
      return { label: "已过期", variant: "secondary" };
    default:
      return { label: status, variant: "secondary" };
  }
}

export function formatExportExpiryCountdown(
  expiresAt: string | null,
  nowMs: number = Date.now(),
): string {
  if (!expiresAt) {
    return "-";
  }
  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresMs)) {
    return "-";
  }
  const remaining = expiresMs - nowMs;
  if (remaining <= 0) {
    return "已过期";
  }
  if (remaining >= DAY_MS) {
    const days = Math.floor(remaining / DAY_MS);
    const hours = Math.floor((remaining % DAY_MS) / HOUR_MS);
    return hours > 0 ? `剩余 ${days} 天 ${hours} 小时` : `剩余 ${days} 天`;
  }
  if (remaining >= HOUR_MS) {
    const hours = Math.floor(remaining / HOUR_MS);
    const minutes = Math.floor((remaining % HOUR_MS) / MINUTE_MS);
    return minutes > 0 ? `剩余 ${hours} 小时 ${minutes} 分钟` : `剩余 ${hours} 小时`;
  }
  if (remaining >= MINUTE_MS) {
    const minutes = Math.floor(remaining / MINUTE_MS);
    return `剩余 ${minutes} 分钟`;
  }
  return "即将过期";
}

export function isExportJobDownloadable(
  job: { status: ExportJobStatus; fileId: number | null; expiresAt: string | null },
  nowMs: number = Date.now(),
): boolean {
  if (job.status !== EXPORT_JOB_STATUSES.COMPLETED || job.fileId === null) {
    return false;
  }
  if (!job.expiresAt) {
    return true;
  }
  const expiresMs = Date.parse(job.expiresAt);
  return Number.isNaN(expiresMs) ? true : expiresMs > nowMs;
}

export function HeaderExportCenter() {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const exportsQuery = $api.useQuery(
    "get",
    "/api/exports",
    {
      params: {
        query: {
          page: 1,
          pageSize: sheetOpen ? 20 : 5,
        },
      },
    },
    {
      staleTime: 60_000,
      refetchInterval: (query) => {
        if (!sheetOpen) return false;
        const list = query.state.data?.items ?? [];
        const hasActive = list.some(
          (item) =>
            item.status === EXPORT_JOB_STATUSES.PENDING ||
            item.status === EXPORT_JOB_STATUSES.PROCESSING,
        );
        return hasActive ? 3_000 : false;
      },
    },
  );

  useEffect(() => {
    if (!sheetOpen) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [sheetOpen]);

  const handleSheetOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setNowMs(Date.now());
    }
    setSheetOpen(nextOpen);
  };

  const items = exportsQuery.data?.items ?? [];
  const activeCount = items.filter(
    (item) =>
      item.status === EXPORT_JOB_STATUSES.PENDING || item.status === EXPORT_JOB_STATUSES.PROCESSING,
  ).length;

  const handleDownload = async (jobId: number) => {
    if (downloadingId !== null) return;
    setDownloadingId(jobId);
    try {
      const { data, error } = await apiFetchClient.GET("/api/exports/{id}/download-url", {
        params: { path: { id: jobId } },
      });
      if (error || !data) {
        const message =
          error &&
          typeof error === "object" &&
          "message" in error &&
          typeof error.message === "string"
            ? error.message
            : "获取受控下载链接失败";
        toast.error(message);
        return;
      }
      window.open(data.downloadUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "获取受控下载链接失败");
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <>
      <Button
        aria-label={
          activeCount > 0 ? `我的导出记录（${activeCount} 个任务进行中）` : "我的导出记录"
        }
        className="relative"
        onClick={() => handleSheetOpenChange(true)}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={FileExportIcon} strokeWidth={2} />
        {activeCount > 0 ? (
          <span
            className="pointer-events-none absolute top-0 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-sky-600 px-1 text-[9px] leading-none font-semibold text-white tabular-nums ring-2 ring-card"
            data-testid="export-active-badge"
          >
            {activeCount > 99 ? "99+" : activeCount}
          </span>
        ) : null}
      </Button>

      <Sheet onOpenChange={handleSheetOpenChange} open={sheetOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md" side="right">
          <SheetHeader className="border-b border-border/70 pb-4">
            <div className="flex items-center justify-between gap-2 pr-6">
              <div className="flex items-center gap-2">
                <SheetTitle>我的导出记录</SheetTitle>
                {activeCount > 0 ? (
                  <DictBadge variant="info">{activeCount} 个进行中</DictBadge>
                ) : null}
              </div>
              <Button
                aria-label="刷新导出记录"
                disabled={exportsQuery.isFetching}
                onClick={() => {
                  void exportsQuery.refetch();
                }}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <HugeiconsIcon
                  aria-hidden
                  className="size-3.5"
                  icon={RefreshIcon}
                  strokeWidth={2}
                />
              </Button>
            </div>
            <SheetDescription>
              仅展示您本人发起的异步导出任务；文件到期后将自动清理，下载时实时签发短期受控链接。
            </SheetDescription>
          </SheetHeader>

          <div className="space-y-2.5 p-4">
            {exportsQuery.isPending ? (
              <div className="space-y-2">
                <div className="h-20 animate-pulse rounded-lg bg-muted" />
                <div className="h-20 animate-pulse rounded-lg bg-muted" />
              </div>
            ) : exportsQuery.isError ? (
              <QueryErrorAlert
                className="px-3 py-2.5 text-sm"
                message="加载导出记录失败"
                onRetry={() => void exportsQuery.refetch()}
              />
            ) : items.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                暂无异步导出记录。超过 5,000 条数据的导出会自动进入后台队列并在此展示。
              </div>
            ) : (
              items.map((job) => {
                const statusMeta = getExportStatusBadge(job.status);
                const downloadable = isExportJobDownloadable(job, nowMs);
                const countdown = formatExportExpiryCountdown(job.expiresAt, nowMs);
                const isExpiredDisplay =
                  job.status === EXPORT_JOB_STATUSES.COMPLETED && !downloadable;
                const effectiveBadge = isExpiredDisplay
                  ? { label: "已过期", variant: "secondary" as const }
                  : statusMeta;

                return (
                  <div
                    className="space-y-2 rounded-lg border border-border/70 p-3 text-xs"
                    key={job.id}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div
                          className="truncate text-sm font-medium text-foreground"
                          title={job.fileName}
                        >
                          {job.fileName}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {BIZ_TYPE_LABELS[job.bizType] ?? job.bizType} · 共{" "}
                          {job.totalRows.toLocaleString()} 行
                        </div>
                      </div>
                      <DictBadge variant={effectiveBadge.variant}>{effectiveBadge.label}</DictBadge>
                    </div>

                    {job.errorMessage ? (
                      <div className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
                        {job.errorMessage}
                      </div>
                    ) : null}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
                      <div className="space-y-0.5">
                        <div>创建于 {formatDateTime(job.createdAt)}</div>
                        {job.expiresAt ? <div>有效期：{countdown}</div> : null}
                      </div>

                      {downloadable ? (
                        <Button
                          disabled={downloadingId !== null}
                          onClick={() => {
                            void handleDownload(job.id);
                          }}
                          size="xs"
                          type="button"
                          variant="outline"
                        >
                          <HugeiconsIcon
                            aria-hidden
                            className="mr-1 size-3.5"
                            icon={Download04Icon}
                            strokeWidth={2}
                          />
                          {downloadingId === job.id ? "签发中..." : "受控下载"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
