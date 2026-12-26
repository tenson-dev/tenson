import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { useAdminDateTime } from "../../lib/i18n/date";
import { useAdminFormat } from "../../lib/i18n/format";
import { Can } from "../auth/can";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { DiagnosticDownload } from "./diagnostic-download";

export type Inspection = ApiComponents["schemas"]["StorageInspection"];
const categories = ["managed", "grace_period", "orphan", "retained", "unmanaged"] as const;
const variants = {
  pending: "secondary",
  running: "info",
  completed: "success",
  failed: "destructive",
} as const;

export function inspectionPollInterval(report: Inspection | undefined) {
  return report?.status === "pending" || report?.status === "running" ? 2000 : false;
}

export function InspectionStatus({ status }: Pick<Inspection, "status">) {
  const t = useTranslations("diagnostics");
  return <DictBadge variant={variants[status]}>{t(status)}</DictBadge>;
}

export function InspectionSummary({ report }: { report: Inspection }) {
  const t = useTranslations("diagnostics");
  const { formatNumber, formatBytes } = useAdminFormat();
  const { summary, pendingCleanup, quarantined, truncated } = report;
  if (!summary) return null;
  return (
    <div className="@container space-y-3">
      <dl className="grid grid-cols-2 gap-3 @lg:grid-cols-3 @3xl:grid-cols-5">
        {categories.map((category) => (
          <div key={category} className="min-w-0 space-y-1 rounded-lg border bg-card p-3">
            <dt className="text-xs text-muted-foreground">{t(category)}</dt>
            <dd className="tabular-nums">
              <div className="text-lg font-semibold">{formatNumber(summary[category].count)}</div>
              <div className="text-xs text-muted-foreground">
                {formatBytes(summary[category].bytes)}
              </div>
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs tabular-nums">
        <span className="font-medium">{t("databaseFiles")}</span>
        {pendingCleanup !== null && <span>{t("pendingCleanup", { count: pendingCleanup })}</span>}
        {quarantined !== null && <span>{t("quarantined", { count: quarantined })}</span>}
        {truncated && (
          <DictBadge variant="warning" className="whitespace-normal">
            {t("scanLimit")}
          </DictBadge>
        )}
      </div>
    </div>
  );
}

function OrphanSample({ report }: { report: ApiComponents["schemas"]["StorageInspectionDetail"] }) {
  const t = useTranslations("diagnostics");
  const { formatBytes } = useAdminFormat();
  const formatDateTime = useAdminDateTime();
  return (
    <section className="min-w-0 space-y-3">
      <h3 className="text-sm font-semibold">
        {t("sample", { count: report.orphanSample.length })}
      </h3>
      {report.orphanSample.length > 0 && (
        <>
          <Can
            permission={[
              PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW,
              PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT,
            ]}
          >
            <div className="flex flex-wrap gap-2">
              <DiagnosticDownload sample={{ id: report.id, format: "json" }} />
              <DiagnosticDownload sample={{ id: report.id, format: "csv" }} />
            </div>
          </Can>
          <ScrollArea className="max-h-[45vh] min-w-0 rounded-lg border">
            <ul className="divide-y text-xs">
              {report.orphanSample.map((object) => (
                <li key={object.key} className="min-w-0 space-y-1 p-3">
                  <code className="block [overflow-wrap:anywhere] whitespace-pre-wrap">
                    {object.key}
                  </code>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground tabular-nums">
                    <span>{formatBytes(object.sizeBytes)}</span>
                    <span>{t("modified", { time: formatDateTime(object.lastModified) })}</span>
                  </div>
                </li>
              ))}
            </ul>
          </ScrollArea>
        </>
      )}
    </section>
  );
}

export function InspectionSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations("diagnostics");
  const formatDateTime = useAdminDateTime();
  const detail = $api.useQuery(
    "get",
    "/api/monitor/diagnostics/storage-inspections/{id}",
    { params: { path: { id } } },
    {
      gcTime: 0,
      refetchInterval: ({ state }) =>
        state.status === "success" && inspectionPollInterval(state.data),
    },
  );
  const report = detail.data;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>{t("detailTitle")}</SheetTitle>
          <SheetDescription>{report && formatDateTime(report.createdAt)}</SheetDescription>
        </SheetHeader>
        <SheetBody className="min-w-0 space-y-4">
          {detail.isPending && <Skeleton className="h-28" />}
          {detail.isError && (
            <QueryErrorAlert message={t("detailFailed")} onRetry={() => void detail.refetch()} />
          )}
          {report && (
            <>
              <InspectionStatus status={report.status} />
              {report.status === "failed" && report.errorMessage && (
                <p role="alert" className="text-sm [overflow-wrap:anywhere] text-destructive">
                  {report.errorMessage}
                </p>
              )}
              <InspectionSummary report={report} />
              {report.status === "completed" && <OrphanSample report={report} />}
            </>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
