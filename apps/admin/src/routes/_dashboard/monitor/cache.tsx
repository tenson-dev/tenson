import { createFileRoute } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS } from "@workspace/shared";
import { DataTableRowActions } from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { AdminPage } from "../../../components/server-data-table";
import { createAdminTranslator } from "../../../i18n/messages";
import { $api } from "../../../lib/api";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminFormat } from "../../../lib/format";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";

type CacheNamespaceDescriptor = ApiComponents["schemas"]["CacheNamespaceDescriptor"];
type CacheKeyItem = ApiComponents["schemas"]["CacheKeyItem"];
type CacheNamespaceId = CacheNamespaceDescriptor["id"];

type CacheConfirmAction =
  | { kind: "key"; item: CacheKeyItem }
  | { kind: "namespace"; spec: CacheNamespaceDescriptor };

export const Route = createFileRoute("/_dashboard/monitor/cache")({
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_CACHE_LIST),
  component: CacheMonitorPage,
  head: ({ match }) => ({
    meta: [{ title: createAdminTranslator(match.context.regional)("operations.cacheMonitoring") }],
  }),
});

function CacheMonitorPage() {
  const t = useTranslations("operations");
  const locale = useLocale();
  const { formatBytes, formatDuration, formatNumber, formatTtl } = useAdminFormat();
  const canDeleteCache = useHasPermission(PERMISSIONS.MONITOR_CACHE_DELETE);
  const [selectedNamespace, setSelectedNamespace] = useState<CacheNamespaceId>("authz");
  const [cursor, setCursor] = useState("0");
  const [cursorHistory, setCursorHistory] = useState<string[]>([]);
  const [keyword, setKeyword] = useState("");
  const [draftKeyword, setDraftKeyword] = useState("");
  const [inspectTarget, setInspectTarget] = useState<CacheKeyItem | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const deleteConfirm = useConfirmAction<CacheConfirmAction>();

  const overviewQuery = $api.useQuery("get", "/api/monitor/cache/overview", {
    headers: { "accept-language": locale },
  });
  const keysQuery = $api.useQuery("get", "/api/monitor/cache/keys", {
    params: {
      query: {
        namespace: selectedNamespace,
        cursor,
        pageSize: 20,
        ...(keyword ? { keyword } : {}),
      },
    },
  });
  const valueQuery = $api.useQuery(
    "get",
    "/api/monitor/cache/value",
    {
      params: { query: { key: inspectTarget?.key ?? "" } },
    },
    {
      enabled: sheetOpen && Boolean(inspectTarget?.key),
    },
  );

  const overview = overviewQuery.data;
  const namespaces = overview?.namespaces ?? [];
  const activeNamespaceSpec =
    namespaces.find((item) => item.id === selectedNamespace) ?? namespaces[0] ?? null;
  const keyItems = keysQuery.data?.items ?? [];

  const selectNamespace = (next: CacheNamespaceId) => {
    setSelectedNamespace(next);
    setCursor("0");
    setCursorHistory([]);
    setKeyword("");
    setDraftKeyword("");
  };

  return (
    <AdminPage
      actions={
        <Button
          onClick={() => {
            void overviewQuery.refetch();
            void keysQuery.refetch();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("refreshStatus")}
        </Button>
      }
      description={t("cacheDescription")}
      title={t("cacheMonitoring")}
    >
      {overviewQuery.isError ? (
        <QueryErrorAlert
          message={t("cacheOverviewLoadFailed")}
          onRetry={() => void overviewQuery.refetch()}
        />
      ) : null}

      {/* Redis runtime KPI cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs text-muted-foreground">{t("redisVersionUptime")}</div>
          <div className="mt-1 text-lg font-semibold">
            {overview ? `v${overview.redisVersion}` : "-"}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("cacheUptime", {
              duration: overview ? formatDuration(overview.uptimeSeconds) : "-",
            })}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs text-muted-foreground">{t("memoryUsagePeak")}</div>
          <div className="mt-1 text-lg font-semibold">
            {overview ? formatBytes(overview.usedMemoryBytes) : "-"}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("peakMemory", { value: overview ? formatBytes(overview.usedMemoryPeakBytes) : "-" })}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs text-muted-foreground">{t("keysInDatabaseConnections")}</div>
          <div className="mt-1 text-lg font-semibold">
            {overview ? formatNumber(overview.totalKeys) : "-"}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("cacheActivity", {
              clients: overview ? formatNumber(overview.connectedClients) : "-",
              ops: overview?.instantaneousOpsPerSec ?? 0,
            })}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs text-muted-foreground">{t("cacheHitRate")}</div>
          <div className="mt-1 text-lg font-semibold">
            {overview?.hitRatePercent !== null && overview?.hitRatePercent !== undefined
              ? formatNumber(overview.hitRatePercent / 100, {
                  style: "percent",
                  maximumFractionDigits: 2,
                })
              : t("noStatisticsAvailable")}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("cacheHitsAndMisses", {
              hits: overview?.keyspaceHits ?? 0,
              misses: overview?.keyspaceMisses ?? 0,
            })}
          </div>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        {/* Controlled namespace directory */}
        <aside className="space-y-2 rounded-xl border bg-card p-3 shadow-xs">
          <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
            {t("managedNamespaces")}
          </div>
          <div className="space-y-1">
            {namespaces.map((spec) => {
              const active = spec.id === selectedNamespace;
              return (
                <button
                  className={
                    active
                      ? "w-full rounded-lg border border-primary/40 bg-primary/5 p-2.5 text-left transition-colors"
                      : "w-full rounded-lg border border-transparent p-2.5 text-left transition-colors hover:bg-muted/60"
                  }
                  key={spec.id}
                  onClick={() => selectNamespace(spec.id)}
                  type="button"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{spec.label}</span>
                    <div className="flex items-center gap-1">
                      {spec.readOnly ? (
                        <DictBadge variant="secondary">{t("readOnly")}</DictBadge>
                      ) : null}
                      {spec.sensitive ? (
                        <DictBadge variant="warning">{t("redacted")}</DictBadge>
                      ) : null}
                    </div>
                  </div>
                  <code className="mt-1 block font-mono text-[11px] text-muted-foreground">
                    {spec.prefix}*
                  </code>
                  <p className="mt-1 text-[11px] text-muted-foreground">{spec.description}</p>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Cursor-paginated SCAN key browser */}
        <section className="space-y-3 rounded-xl border bg-card p-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">
                {activeNamespaceSpec?.label ?? t("cacheKeys")}{" "}
                <code className="ml-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-normal text-muted-foreground">
                  {activeNamespaceSpec?.prefix ?? ""}*
                </code>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  setCursor("0");
                  setCursorHistory([]);
                  setKeyword(draftKeyword.trim());
                }}
              >
                <Input
                  aria-label={t("filterKeysInThisNamespace")}
                  className="h-8 w-52 px-2.5 text-xs md:text-xs"
                  onChange={(event) => setDraftKeyword(event.target.value)}
                  placeholder={t("filterByKeyName")}
                  type="search"
                  value={draftKeyword}
                />
                <Button size="xs" type="submit" variant="outline">
                  {t("scan")}
                </Button>
              </form>

              <Can permission={PERMISSIONS.MONITOR_CACHE_DELETE}>
                {activeNamespaceSpec && !activeNamespaceSpec.readOnly ? (
                  <Button
                    onClick={() =>
                      deleteConfirm.request({ kind: "namespace", spec: activeNamespaceSpec })
                    }
                    size="xs"
                    type="button"
                    variant="destructive"
                  >
                    {t("clearNamespace")}
                  </Button>
                ) : activeNamespaceSpec?.readOnly ? (
                  <DictBadge variant="secondary">{t("protectedReadOnlyNamespace")}</DictBadge>
                ) : null}
              </Can>
            </div>
          </div>

          {keysQuery.isError ? (
            <QueryErrorAlert
              message={t("cacheScanFailed")}
              onRetry={() => void keysQuery.refetch()}
            />
          ) : null}

          <div className="overflow-hidden rounded-lg border border-border/70">
            <Table className="text-xs">
              <TableHeader>
                <TableRow className="border-border/70 bg-muted/40 text-[11px] text-muted-foreground hover:bg-muted/40">
                  <TableHead className="h-8 px-3 py-2 text-muted-foreground">
                    {t("cacheKey")}
                  </TableHead>
                  <TableHead className="h-8 px-3 py-2 text-muted-foreground">{t("type")}</TableHead>
                  <TableHead className="h-8 px-3 py-2 text-muted-foreground">
                    {t("remainingTtl")}
                  </TableHead>
                  <TableHead className="h-8 px-3 py-2 text-right text-muted-foreground">
                    {t("actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {keysQuery.isPending ? (
                  <TableRow>
                    <TableCell className="px-3 py-8 text-center text-muted-foreground" colSpan={4}>
                      {t("scanningCacheKeys")}
                    </TableCell>
                  </TableRow>
                ) : keyItems.length === 0 ? (
                  <TableRow>
                    <TableCell className="px-3 py-8 text-center text-muted-foreground" colSpan={4}>
                      {keysQuery.data?.hasMore
                        ? t("noMatchingKeysInBatch")
                        : t("noMatchingKeysInNamespace")}
                    </TableCell>
                  </TableRow>
                ) : (
                  keyItems.map((item) => (
                    <TableRow className="hover:bg-muted/30" key={item.key}>
                      <TableCell className="max-w-md truncate px-3 py-2 font-mono text-xs">
                        {item.displayKey}
                      </TableCell>
                      <TableCell className="px-3 py-2">
                        <DictBadge variant="secondary">{item.type}</DictBadge>
                      </TableCell>
                      <TableCell className="px-3 py-2 font-mono text-muted-foreground">
                        {formatTtl(item.ttlSeconds)}
                      </TableCell>
                      <TableCell aria-label={t("cacheKeyActions")} className="px-3 py-2 text-right">
                        <DataTableRowActions
                          actions={[
                            {
                              id: "inspect",
                              label: t("viewValue"),
                              onSelect: (target) => {
                                setInspectTarget(target);
                                setSheetOpen(true);
                              },
                            },
                            { type: "separator" },
                            {
                              id: "delete",
                              label: t("delete"),
                              hidden: !canDeleteCache || Boolean(activeNamespaceSpec?.readOnly),
                              destructive: true,
                              onSelect: (target) =>
                                deleteConfirm.request({ kind: "key", item: target }),
                            },
                          ]}
                          maxInline={1}
                          row={item}
                        />
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {t.rich("scanBatch", {
                cursor,
                count: keyItems.length,
                code: (chunks) => <code className="font-mono">{chunks}</code>,
              })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                disabled={cursorHistory.length === 0}
                onClick={() => {
                  const prev = cursorHistory[cursorHistory.length - 1] ?? "0";
                  setCursorHistory((list) => list.slice(0, -1));
                  setCursor(prev);
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("previousBatch")}
              </Button>
              <Button
                disabled={cursor === "0" && cursorHistory.length === 0}
                onClick={() => {
                  setCursor("0");
                  setCursorHistory([]);
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                {t("backToStart")}
              </Button>
              <Button
                disabled={!keysQuery.data?.hasMore}
                onClick={() => {
                  if (!keysQuery.data?.hasMore) return;
                  setCursorHistory((list) => [...list, cursor]);
                  setCursor(keysQuery.data.nextCursor);
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("scanNextBatch")}
              </Button>
            </div>
          </div>
        </section>
      </div>

      {/* Redacted value inspector sheet */}
      <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl" side="right">
          <SheetHeader className="border-b border-border/70 pb-4">
            <SheetTitle>{t("cacheKeyDetails")}</SheetTitle>
            <SheetDescription>
              <code className="font-mono text-xs">{inspectTarget?.displayKey ?? ""}</code>
            </SheetDescription>
          </SheetHeader>

          <div className="space-y-4 p-6 text-xs">
            {valueQuery.isPending ? (
              <div className="h-40 animate-pulse rounded-lg bg-muted" />
            ) : valueQuery.isError ? (
              <QueryErrorAlert message={t("cacheValueLoadFailed")} />
            ) : valueQuery.data ? (
              <>
                <div className="grid grid-cols-3 gap-3 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t("dataType")}</div>
                    <div className="mt-0.5 font-mono font-medium">{valueQuery.data.type}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t("remainingTtl")}</div>
                    <div className="mt-0.5 font-mono font-medium">
                      {formatTtl(valueQuery.data.ttlSeconds)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t("originalSize")}</div>
                    <div className="mt-0.5 font-mono font-medium">
                      {formatBytes(valueQuery.data.sizeBytes)}
                    </div>
                  </div>
                </div>

                {valueQuery.data.redacted ? (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-200">
                    {t("cacheValueRedacted")}
                  </div>
                ) : null}

                <pre className="max-h-[480px] overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">
                  {valueQuery.data.preview}
                </pre>
              </>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>

      <ConfirmActionDialog
        confirmText={(action) =>
          action.kind === "namespace" ? t("confirmClearingNamespace") : t("confirmDeletion")
        }
        controller={deleteConfirm}
        description={(action) =>
          action.kind === "namespace"
            ? action.spec.id === "auth"
              ? t("confirmClearAuthCache", {
                  namespace: action.spec.label,
                  prefix: action.spec.prefix,
                })
              : t("confirmClearCacheNamespace", {
                  namespace: action.spec.label,
                  prefix: action.spec.prefix,
                })
            : t("confirmDeleteCacheKey", { key: action.item.displayKey })
        }
        onConfirm={(action, run) => {
          if (action.kind === "key") {
            const target = action.item;
            return run(
              (api) =>
                api.DELETE("/api/monitor/cache/key", {
                  params: { query: { key: target.key } },
                }),
              {
                fallbackError: t("cacheKeyDeleteFailed"),
                successMessage: t("cacheKeyDeleted", { key: target.displayKey }),
                invalidateKeys: INVALIDATE_SCOPES.cache,
                onSuccess: () => {
                  if (inspectTarget?.key === target.key) {
                    setSheetOpen(false);
                    setInspectTarget(null);
                  }
                },
              },
            );
          }

          const spec = action.spec;
          return run(
            (api) =>
              api.DELETE("/api/monitor/cache/namespace/{namespace}", {
                params: { path: { namespace: spec.id } },
              }),
            {
              fallbackError: t("cacheNamespaceClearFailed"),
              successMessage: (data) =>
                t("cacheNamespaceCleared", {
                  namespace: spec.label,
                  count: data?.clearedKeys ?? 0,
                }),
              invalidateKeys: INVALIDATE_SCOPES.cache,
              onSuccess: () => {
                setCursor("0");
                setCursorHistory([]);
              },
            },
          );
        }}
        title={(action) =>
          action.kind === "namespace" ? t("clearNamespaceCache") : t("deleteCacheKey")
        }
      />
    </AdminPage>
  );
}
