import { DictBadge } from "@workspace/ui/components/dict-badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { Skeleton } from "@workspace/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import diff from "microdiff";

import { $api } from "../../lib/api";
import { formatDateTime } from "../../lib/date";
import { QueryErrorAlert } from "../query-error-alert";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl" side="right">
        <SheetHeader className="border-b border-border/70 pb-4">
          <SheetTitle>操作审计详情 {logId !== null ? `#${logId}` : ""}</SheetTitle>
          <SheetDescription>
            查看脱敏后的请求上下文、模拟登录操作人归属以及核心实体变更前后字段差异。
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-5 p-6 text-xs">
          {detailQuery.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-40 w-full rounded-lg" />
            </div>
          ) : detailQuery.isError ? (
            <QueryErrorAlert
              message="加载审计日志详情失败"
              onRetry={() => void detailQuery.refetch()}
            />
          ) : detail ? (
            <>
              {detail.impersonatedBy ? (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200">
                  <div className="font-medium">模拟登录（Impersonation）代操作审计记录</div>
                  <div className="mt-1 text-[11px]">
                    真实操作者：
                    <span className="font-semibold">
                      {detail.impersonatedByName ??
                        detail.impersonatedByUsername ??
                        detail.impersonatedBy}
                    </span>
                    {detail.impersonatedByUsername ? ` (@${detail.impersonatedByUsername})` : ""}
                    {" → "}
                    被模拟用户：
                    <span className="font-semibold">
                      {detail.userName ?? detail.username ?? detail.userId ?? "-"}
                    </span>
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
                <div>
                  <div className="text-[11px] text-muted-foreground">动作编码</div>
                  <code className="font-mono text-xs font-medium text-foreground">
                    {detail.action}
                  </code>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">状态码 / 耗时</div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <DictBadge variant={getHttpStatusBadgeVariant(detail.statusCode)}>
                      {detail.statusCode}
                    </DictBadge>
                    <span className="text-muted-foreground">{detail.durationMs} ms</span>
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-muted-foreground">请求接口</div>
                  <code className="font-mono text-xs text-foreground">
                    {detail.method} {detail.path}
                  </code>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">操作用户</div>
                  <div>
                    {detail.userName ?? detail.username ?? detail.userId ?? "-"}
                    {detail.username ? (
                      <span className="ml-1 text-muted-foreground">@{detail.username}</span>
                    ) : null}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">来源 IP</div>
                  <div className="font-mono">{detail.ip ?? "-"}</div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">操作时间</div>
                  <div>{formatDateTime(detail.createdAt)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">Session ID</div>
                  <div className="truncate font-mono text-[11px]" title={detail.sessionId ?? ""}>
                    {detail.sessionId ?? "-"}
                  </div>
                </div>
              </div>

              {hasBeforeAfter ? (
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-medium">变更对比（Before / After Diff）</h3>
                    <span className="text-[11px] text-muted-foreground">
                      共 {diffRows.length} 个字段，{changedCount} 项变更
                    </span>
                  </div>

                  {diffRows.length > 0 ? (
                    <div className="overflow-hidden rounded-lg border border-border/70">
                      <Table className="text-xs">
                        <TableHeader>
                          <TableRow className="border-border/70 bg-muted/40 text-[11px] text-muted-foreground hover:bg-muted/40">
                            <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                              字段
                            </TableHead>
                            <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                              变更前 (Before)
                            </TableHead>
                            <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                              变更后 (After)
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
                                        ? "新增"
                                        : row.kind === "removed"
                                          ? "移除"
                                          : "修改"}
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
                      无结构化字段快照差异。
                    </div>
                  )}
                </section>
              ) : null}

              {payload?.request !== undefined ? (
                <section className="space-y-1.5">
                  <h3 className="text-sm font-medium">脱敏请求参数（Request）</h3>
                  <pre className="max-h-56 overflow-auto rounded-lg border border-border/70 bg-muted/30 p-3 font-mono text-[11px] leading-relaxed">
                    {JSON.stringify(payload.request, null, 2)}
                  </pre>
                </section>
              ) : null}

              {payload?.meta && Object.keys(payload.meta).length > 0 ? (
                <section className="space-y-1.5">
                  <h3 className="text-sm font-medium">扩展审计元数据（Meta）</h3>
                  <pre className="max-h-40 overflow-auto rounded-lg border border-border/70 bg-muted/30 p-3 font-mono text-[11px] leading-relaxed">
                    {JSON.stringify(payload.meta, null, 2)}
                  </pre>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
