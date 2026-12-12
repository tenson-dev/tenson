import { Download04Icon, FileExportIcon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetFooter,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";

import { $api, apiFetchClient } from "../lib/api";
import { useAdminDateTime } from "../lib/date";
import {
  formatExportExpiryCountdown,
  getExportStatusBadge,
  isExportJobDownloadable,
  resolveExportJobViewState,
  resolveExportPollInterval,
} from "../lib/export-center";
import { useControlledDownload } from "../lib/file-transfer";
import { usePageBounds } from "../lib/use-page-bounds";
import { QueryErrorAlert } from "./query-error-alert";

export { formatExportExpiryCountdown, getExportStatusBadge, isExportJobDownloadable };

const EXPORT_PAGE_SIZE = 20;

export function HeaderExportCenter() {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("exports");
  const tTransfer = useTranslations("transfer");
  const [page, setPage] = useState(1);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const controlledDownload = useControlledDownload<number>();

  const exportsQuery = $api.useQuery(
    "get",
    "/api/exports",
    {
      params: {
        query: {
          page: sheetOpen ? page : 1,
          pageSize: sheetOpen ? EXPORT_PAGE_SIZE : 1,
        },
      },
    },
    {
      staleTime: 60_000,
      refetchInterval: (query) =>
        resolveExportPollInterval({
          activeCount: query.state.data?.activeCount ?? 0,
          sheetOpen,
        }),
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
      setPage(1);
      setNowMs(Date.now());
    }
    setSheetOpen(nextOpen);
  };

  const { correcting, totalPages } = usePageBounds(
    page,
    EXPORT_PAGE_SIZE,
    sheetOpen ? exportsQuery.data?.total : undefined,
    setPage,
  );
  const items = exportsQuery.data?.items ?? [];
  const activeCount = exportsQuery.data?.activeCount ?? 0;

  const handleDownload = async (jobId: number) => {
    await controlledDownload.download(jobId, () =>
      apiFetchClient.GET("/api/exports/{id}/download-url", {
        params: { path: { id: jobId } },
      }),
    );
  };

  return (
    <>
      <Button
        aria-label={activeCount > 0 ? t("titleActive", { count: activeCount }) : t("title")}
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
        <SheetContent className="w-full sm:max-w-md" side="right">
          <SheetHeader className="border-b border-border/70 pb-4">
            <div className="flex items-center justify-between gap-2 pr-6">
              <div className="flex items-center gap-2">
                <SheetTitle>{t("title")}</SheetTitle>
                {activeCount > 0 ? (
                  <DictBadge variant="info">{t("activeCount", { count: activeCount })}</DictBadge>
                ) : null}
              </div>
              <Button
                aria-label={t("refresh")}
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
            <SheetDescription>{t("description")}</SheetDescription>
          </SheetHeader>

          <ScrollArea className="min-h-0 flex-1" key={page}>
            <div className="space-y-2.5 p-4">
              {exportsQuery.isPending || correcting ? (
                <div className="space-y-2">
                  <div className="h-20 animate-pulse rounded-lg bg-muted" />
                  <div className="h-20 animate-pulse rounded-lg bg-muted" />
                </div>
              ) : exportsQuery.isError ? (
                <QueryErrorAlert
                  className="px-3 py-2.5 text-sm"
                  message={t("loadFailed")}
                  onRetry={() => void exportsQuery.refetch()}
                />
              ) : items.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                  {t("empty", { count: exportsQuery.data.syncExportMaxRows })}
                </div>
              ) : (
                items.map((job) => {
                  const view = resolveExportJobViewState(job, t, nowMs);

                  return (
                    <div
                      className="space-y-2 rounded-lg border border-border/70 p-3 text-xs"
                      data-testid={`export-job-${job.id}`}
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
                            {t("rowCount", { type: view.bizTypeLabel, count: job.totalRows })}
                          </div>
                        </div>
                        <DictBadge variant={view.badge.variant}>{view.badge.label}</DictBadge>
                      </div>

                      {view.errorMessage ? (
                        <div className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
                          {view.errorMessage}
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
                        <div className="space-y-0.5">
                          <div>{t("createdAt", { date: formatDateTime(job.createdAt) })}</div>
                          {job.expiresAt ? (
                            <div>{t("expiresIn", { countdown: view.countdown })}</div>
                          ) : null}
                        </div>

                        {view.downloadable ? (
                          <Button
                            disabled={controlledDownload.pending}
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
                            {controlledDownload.isDownloading(job.id)
                              ? tTransfer("gettingDownloadLink")
                              : tTransfer("controlledDownload")}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </ScrollArea>
          {totalPages > 1 && !correcting ? (
            <SheetFooter className="flex-row items-center justify-between border-t p-4">
              <span className="text-xs text-muted-foreground tabular-nums">
                {t("pagination", { page, totalPages })}
              </span>
              <div className="flex gap-2">
                <Button
                  disabled={page === 1 || exportsQuery.isFetching}
                  onClick={() => setPage(page - 1)}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {t("previous")}
                </Button>
                <Button
                  disabled={page === totalPages || exportsQuery.isFetching}
                  onClick={() => setPage(page + 1)}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {t("next")}
                </Button>
              </div>
            </SheetFooter>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}
