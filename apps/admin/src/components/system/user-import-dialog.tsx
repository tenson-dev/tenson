import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api, apiFetchClient } from "../../lib/api/client";
import { useControlledDownload } from "../../lib/api/file-transfer";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { uploadWorkbook } from "../../lib/excel/import-controller";
import { useAdminDateTime } from "../../lib/i18n/date";
import { DownloadButton } from "../attachments/download-button";
import { ImportDialog } from "../table/import-dialog";

const path = "/api/users/import";

export function UserImportDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("system.imports");
  return (
    <ImportDialog
      {...props}
      templateUrl={`${path}/template`}
      requestImport={(file) => uploadWorkbook({ path, file, conflictPolicy: "error" })}
      requestJobStatus={(jobId) =>
        apiFetchClient.GET("/api/users/import/jobs/{jobId}", {
          params: { path: { jobId } },
        })
      }
      title={t("title")}
      description={t("description")}
      templateHelp={t("templateHelp")}
      templateFileName={t("fileTemplate")}
      invalidateKeys={INVALIDATE_SCOPES.users}
      requestReport={requestReport}
      history={<UserImportHistory />}
    />
  );
}

function requestReport(fileId: number) {
  return apiFetchClient.GET("/api/users/import/error-reports/{fileId}/download-url", {
    params: { path: { fileId } },
  });
}

function UserImportHistory() {
  const t = useTranslations("system.imports");
  const format = useAdminDateTime();
  const [page, setPage] = useState(1);
  const pageSize = 5;
  const reports = useControlledDownload<number>();
  const query = $api.useQuery(
    "get",
    "/api/users/import/jobs",
    { params: { query: { page, pageSize } } },
    {
      refetchOnMount: "always",
      refetchInterval: ({ state }) =>
        state.data?.items.some((job) => job.status === "pending" || job.status === "processing")
          ? 2000
          : false,
    },
  );
  if (query.isError)
    return (
      <Button type="button" variant="outline" onClick={() => void query.refetch()}>
        {t("retryHistory")}
      </Button>
    );
  if (!query.data?.total) return null;
  return (
    <section className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-medium">{t("history")}</h3>
      <ul className="divide-y">
        {query.data.items.map((job) => {
          const reportId = job.errorReportFileId;
          const result =
            job.status === "completed"
              ? t("success", {
                  createdCount: job.createdCount,
                  updatedCount: job.updatedCount,
                  skippedCount: job.skippedCount,
                })
              : job.status === "validation_failed"
                ? t("validationSummary", {
                    totalRows: job.totalRows,
                    failedRows: job.failedRowCount,
                    errorCount: job.errorCount,
                  })
                : job.status === "failed"
                  ? job.errorMessage || t("failed")
                  : job.status === "pending"
                    ? t("queued")
                    : !job.totalRows
                      ? t("historyProcessing", { processed: job.processedRows })
                      : t("historyProgress", {
                          processed: job.processedRows,
                          total: job.totalRows,
                        });
          return (
            <li
              key={job.jobId}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <p className="truncate font-medium">{job.fileName}</p>
                <p className="text-muted-foreground">
                  {format(job.createdAt)} · {result}
                </p>
                {job.status === "validation_failed" && !reportId && <p>{t("historyNoReport")}</p>}
              </div>
              {reportId && (
                <DownloadButton
                  disabled={reports.pending}
                  onDownload={async () => {
                    await reports.download(reportId, () => requestReport(reportId), {
                      fallbackError: t("reportLinkFailed"),
                    });
                  }}
                >
                  {t("downloadReport")}
                </DownloadButton>
              )}
            </li>
          );
        })}
      </ul>
      {query.data.total > pageSize && (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            {t("previous")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={page * pageSize >= query.data.total}
            onClick={() => setPage(page + 1)}
          >
            {t("next")}
          </Button>
        </div>
      )}
    </section>
  );
}
