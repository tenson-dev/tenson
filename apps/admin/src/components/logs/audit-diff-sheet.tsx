import { isPlainRecord } from "@tenson/shared";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tenson/ui/components/table";
import diff from "microdiff";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { useAdminDateTime } from "../../lib/i18n/date";
import { useAdminFormat } from "../../lib/i18n/format";
import { QueryErrorAlert } from "../feedback/query-error-alert";

function formatCellValue(value: unknown): string {
  if (value === undefined) return "—";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value, null, 2);
}

export function buildFieldDiffRows(before: unknown, after: unknown) {
  const beforeObj = isPlainRecord(before) ? before : {};
  const afterObj = isPlainRecord(after) ? after : {};
  const keys = Array.from(new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)])).sort();

  const changedTopLevelKeys = new Set<string>();
  for (const change of diff(beforeObj, afterObj)) {
    const topKey = change.path[0];
    if (typeof topKey === "string") {
      changedTopLevelKeys.add(topKey);
    }
  }

  return keys.map((key) => {
    const prev = beforeObj[key];
    const next = afterObj[key];

    let kind: "added" | "removed" | "changed" | "unchanged" = "unchanged";
    if (prev === undefined && next !== undefined) {
      kind = "added";
    } else if (prev !== undefined && next === undefined) {
      kind = "removed";
    } else if (changedTopLevelKeys.has(key)) {
      kind = "changed";
    }

    return {
      key,
      before: formatCellValue(prev),
      after: formatCellValue(next),
      kind,
    };
  });
}

export function getHttpStatusBadgeVariant(statusCode: number) {
  if (statusCode >= 200 && statusCode < 300) return "success" as const;
  if (statusCode >= 400 && statusCode < 500) return "warning" as const;
  if (statusCode >= 500) return "destructive" as const;
  return "secondary" as const;
}

export interface AuditDiffSheetProps {
  logId: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AuditDiffSheet({ logId, open, onOpenChange }: AuditDiffSheetProps) {
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const detailQuery = $api.useQuery(
    "get",
    "/api/logs/audit/{id}",
    {
      params: { path: { id: logId ?? 0 } },
    },
    {
      enabled: open && logId !== null,
    },
  );

  const detail = detailQuery.data;
  const payload = detail?.payload ?? null;
  const hasBeforeAfter =
    payload !== null && (payload.before !== undefined || payload.after !== undefined);
  const diffRows = hasBeforeAfter ? buildFieldDiffRows(payload.before, payload.after) : [];
  const changedCount = diffRows.filter((row) => row.kind !== "unchanged").length;

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="w-full sm:max-w-2xl" side="right">
        <SheetHeader>
          <SheetTitle>
            {t("auditLogDetails")}
            {logId !== null ? ` #${logId}` : ""}
          </SheetTitle>
          <SheetDescription>{t("auditDetailDescription")}</SheetDescription>
        </SheetHeader>

        <SheetBody className="space-y-5 text-xs">
          {detailQuery.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-40 w-full rounded-lg" />
            </div>
          ) : detailQuery.isError ? (
            <QueryErrorAlert
              message={t("auditLogDetailLoadFailed")}
              onRetry={() => void detailQuery.refetch()}
            />
          ) : detail ? (
            <>
              {detail.impersonatedBy ? (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200">
                  <div className="font-medium">{t("activityDuringImpersonation")}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                    <span>{t("impersonatingActor")}</span>
                    <span className="font-semibold">
                      {detail.impersonatedByName ??
                        detail.impersonatedByUsername ??
                        detail.impersonatedBy}
                    </span>
                    {detail.impersonatedByUsername ? (
                      <span>(@{detail.impersonatedByUsername})</span>
                    ) : null}
                    {detail.impersonatedByArchived ? (
                      <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
                    ) : null}
                    <span>→</span>
                    <span>{t("impersonatedUser")}</span>
                    <span className="font-semibold">
                      {detail.userName ?? detail.username ?? detail.userId ?? "-"}
                    </span>
                    {detail.userArchived ? (
                      <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("actionCode")}</div>
                  <code className="font-mono text-xs font-medium text-foreground">
                    {detail.action}
                  </code>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("statusCodeDuration")}</div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <DictBadge variant={getHttpStatusBadgeVariant(detail.statusCode)}>
                      {detail.statusCode}
                    </DictBadge>
                    <span className="text-muted-foreground">
                      {formatNumber(detail.durationMs, { style: "unit", unit: "millisecond" })}
                    </span>
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-muted-foreground">{t("endpoint")}</div>
                  <code className="font-mono text-xs text-foreground">
                    {detail.method} {detail.path}
                  </code>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("actorUser")}</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>{detail.userName ?? detail.username ?? detail.userId ?? "-"}</span>
                    {detail.username ? (
                      <span className="text-muted-foreground">@{detail.username}</span>
                    ) : null}
                    {detail.userArchived ? (
                      <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
                    ) : null}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("sourceIp")}</div>
                  <div className="font-mono">{detail.ip ?? "-"}</div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("time")}</div>
                  <div>{formatDateTime(detail.createdAt)}</div>
                </div>
                {detail.apiKeyId ? (
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t("apiKeyId")}</div>
                    <div className="truncate font-mono text-[11px]" title={detail.apiKeyId}>
                      {detail.apiKeyId}
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t("sessionId")}</div>
                    <div className="truncate font-mono text-[11px]" title={detail.sessionId ?? ""}>
                      {detail.sessionId ?? "-"}
                    </div>
                  </div>
                )}
              </div>

              {hasBeforeAfter ? (
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-medium">{t("changesBeforeAndAfter")}</h3>
                    <span className="text-[11px] text-muted-foreground">
                      {t("auditDiffCounts", { fields: diffRows.length, changed: changedCount })}
                    </span>
                  </div>

                  {diffRows.length > 0 ? (
                    <div className="overflow-hidden rounded-lg border border-border/70">
                      <Table className="text-xs">
                        <TableHeader>
                          <TableRow className="border-border/70 bg-muted/40 text-[11px] text-muted-foreground hover:bg-muted/40">
                            <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                              {t("field")}
                            </TableHead>
                            <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                              {t("before")}
                            </TableHead>
                            <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                              {t("after")}
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {diffRows.map((row) => (
                            <TableRow
                              className={
                                row.kind === "changed"
                                  ? "bg-amber-500/5"
                                  : row.kind === "added"
                                    ? "bg-emerald-500/5"
                                    : row.kind === "removed"
                                      ? "bg-destructive/5"
                                      : undefined
                              }
                              key={row.key}
                            >
                              <TableCell className="px-2.5 py-2 align-top font-mono font-medium">
                                <div className="flex items-center gap-1.5">
                                  <span>{row.key}</span>
                                  {row.kind !== "unchanged" ? (
                                    <span
                                      className={
                                        row.kind === "added"
                                          ? "rounded bg-emerald-500/15 px-1 text-[10px] text-emerald-700 dark:text-emerald-300"
                                          : row.kind === "removed"
                                            ? "rounded bg-destructive/15 px-1 text-[10px] text-destructive"
                                            : "rounded bg-amber-500/15 px-1 text-[10px] text-amber-700 dark:text-amber-300"
                                      }
                                    >
                                      {row.kind === "added"
                                        ? t("added")
                                        : row.kind === "removed"
                                          ? t("removed")
                                          : t("modified")}
                                    </span>
                                  ) : null}
                                </div>
                              </TableCell>
                              <TableCell className="max-w-[200px] px-2.5 py-2 align-top font-mono break-all whitespace-pre-wrap text-muted-foreground">
                                {row.before}
                              </TableCell>
                              <TableCell className="max-w-[200px] px-2.5 py-2 align-top font-mono break-all whitespace-pre-wrap text-foreground">
                                {row.after}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-border/70 bg-muted/20 p-3 text-muted-foreground">
                      {t("noStructuredFieldChanges")}
                    </div>
                  )}
                </section>
              ) : null}

              {payload?.request !== undefined ? (
                <section className="space-y-1.5">
                  <h3 className="text-sm font-medium">{t("requestDataRedacted")}</h3>
                  <ScrollArea className="max-h-56 rounded-lg border border-border/70 bg-muted/30">
                    <pre className="p-3 font-mono text-[11px] leading-relaxed wrap-anywhere whitespace-pre-wrap">
                      {JSON.stringify(payload.request, null, 2)}
                    </pre>
                  </ScrollArea>
                </section>
              ) : null}

              {payload?.meta && Object.keys(payload.meta).length > 0 ? (
                <section className="space-y-1.5">
                  <h3 className="text-sm font-medium">{t("auditMeta")}</h3>
                  <ScrollArea className="max-h-40 rounded-lg border border-border/70 bg-muted/30">
                    <pre className="p-3 font-mono text-[11px] leading-relaxed wrap-anywhere whitespace-pre-wrap">
                      {JSON.stringify(payload.meta, null, 2)}
                    </pre>
                  </ScrollArea>
                </section>
              ) : null}
            </>
          ) : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
