import type { exportCardSchema } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Card, CardContent } from "@tenson/ui/components/card";
import { useTranslations } from "use-intl";
import type { z } from "zod";

import { $api, apiFetchClient } from "../../../lib/api/client";
import { useControlledDownload } from "../../../lib/api/file-transfer";
import {
  EXPORT_POLL_CLOSED_ACTIVE_INTERVAL_MS,
  resolveExportJobViewState,
} from "../../../lib/excel/export-center";
import { DownloadButton } from "../../attachments/download-button";
import { QueryErrorAlert } from "../../feedback/query-error-alert";

export function ExportCard({ jobId, fileName, totalRows }: z.output<typeof exportCardSchema>) {
  const t = useTranslations("exports");
  const transfer = useTranslations("transfer");
  const download = useControlledDownload<number>();
  // RealtimeProvider invalidates this query on export.completed and reconnection.
  // Read by id on mount too: the worker can finish before the card arrives.
  const query = $api.useQuery(
    "get",
    "/api/exports",
    {
      params: { query: { jobId, page: 1, pageSize: 1 } },
    },
    {
      gcTime: 0,
      refetchInterval: ({ state }) => {
        const status = state.data?.items[0]?.status;
        return status === "pending" || status === "processing"
          ? EXPORT_POLL_CLOSED_ACTIVE_INTERVAL_MS
          : false;
      },
    },
  );
  const job = query.data?.items[0];
  const view = job && resolveExportJobViewState(job, t, query.dataUpdatedAt);
  return (
    <Card size="sm" className="min-w-0">
      <CardContent className="grid gap-2">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{fileName}</p>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>{t("rowCount", { type: t("users"), count: job?.totalRows ?? totalRows })}</span>
          {query.isError ? (
            <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
          ) : (
            <output>
              <DictBadge variant={view?.badge.variant ?? "secondary"}>
                {view?.badge.label ?? t(query.isPending ? "pending" : "expired")}
              </DictBadge>
            </output>
          )}
        </div>
        {view?.downloadable && !query.isError && (
          <DownloadButton
            disabled={download.pending}
            onDownload={async () => {
              await download.download(jobId, () =>
                apiFetchClient.GET("/api/exports/{id}/download-url", {
                  params: { path: { id: jobId } },
                }),
              );
            }}
          >
            {transfer(download.pending ? "gettingDownloadLink" : "controlledDownload")}
          </DownloadButton>
        )}
      </CardContent>
    </Card>
  );
}
