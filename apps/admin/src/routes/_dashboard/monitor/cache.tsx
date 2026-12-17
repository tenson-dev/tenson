import {
  Activity01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Copy01Icon,
  Database01Icon,
  Delete02Icon,
  InformationCircleIcon,
  Key01Icon,
  Layers01Icon,
  LockIcon,
  RamMemoryIcon,
  RotateLeft01Icon,
  Search01Icon,
  ServerStack01Icon,
  Shield01Icon,
  ShieldKeyIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { createFileRoute } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS } from "@workspace/shared";
import { DataTableRowActions } from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import { Input } from "@workspace/ui/components/input";
import { Progress } from "@workspace/ui/components/progress";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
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
import { toast } from "@workspace/ui/components/toast";
import { cn } from "@workspace/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import {
  computePeakMemoryRatio,
  detectPreviewFormat,
  resolveHitRateProgressClass,
  resolveHitRateTextClass,
  resolveHitRateTone,
  resolveRedisTypeBadgeVariant,
  resolveTtlTextClass,
  resolveTtlTone,
} from "../../../components/monitor/cache-monitor-helpers";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { RefreshButton } from "../../../components/refresh-button";
import { rowActionIcons } from "../../../components/row-action-icons";
import { AdminPage } from "../../../components/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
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

const NAMESPACE_ICONS: Record<CacheNamespaceId, IconSvgElement> = {
  authz: ShieldKeyIcon,
  dict: Layers01Icon,
  config: Database01Icon,
  rateLimit: Activity01Icon,
  idempotency: Shield01Icon,
  bull: ServerStack01Icon,
  jobLock: LockIcon,
  sseReplay: RotateLeft01Icon,
  serverNodes: ServerStack01Icon,
  ssoState: ShieldKeyIcon,
  metering: ShieldKeyIcon,
  agent: ShieldKeyIcon,
  agentMemory: ShieldKeyIcon,
};

export const Route = createFileRoute("/_dashboard/monitor/cache")({
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_CACHE_LIST),
  component: CacheMonitorPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.cacheMonitoring") }],
  }),
});

function CacheKpiCard({
  icon,
  label,
  value,
  valueClassName,
  subtext,
  progress,
  progressClassName,
}: {
  icon: IconSvgElement;
  label: string;
  value: string;
  valueClassName?: string;
  subtext: string;
  progress?: number | null;
  progressClassName?: string;
}) {
  return (
    <div className="flex flex-col justify-between gap-2.5 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-muted/70 text-foreground/80">
          <HugeiconsIcon icon={icon} size={14} strokeWidth={1.8} />
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div className="space-y-1.5">
        <div
          className={cn(
            "font-mono text-2xl font-semibold tracking-tight tabular-nums",
            valueClassName,
          )}
        >
          {value}
        </div>
        {progress !== undefined && progress !== null ? (
          <Progress
            aria-label={label}
            className={cn("h-1.5", progressClassName)}
            value={progress}
          />
        ) : null}
        <div className="truncate text-xs text-muted-foreground tabular-nums" title={subtext}>
          {subtext}
        </div>
      </div>
    </div>
  );
}

function CacheKpiSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {[0, 1, 2, 3].map((idx) => (
        <div className="space-y-3 rounded-xl border bg-card p-4 shadow-xs" key={idx}>
          <div className="flex items-center gap-2">
            <Skeleton className="size-6 rounded-md" />
            <Skeleton className="h-3.5 w-28" />
          </div>
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-3.5 w-36" />
        </div>
      ))}
    </div>
  );
}

function NamespaceListSkeleton() {
  return (
    <div className="space-y-1.5">
      {[0, 1, 2, 3, 4].map((idx) => (
        <div className="space-y-1.5 rounded-lg border border-transparent p-2.5" key={idx}>
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-3 w-full" />
        </div>
      ))}
    </div>
  );
}

function KeysTableSkeleton() {
  return (
    <>
      {[0, 1, 2, 3, 4].map((idx) => (
        <TableRow key={idx}>
          <TableCell className="px-3.5 py-2.5">
            <Skeleton className="h-4 w-64 max-w-full" />
          </TableCell>
          <TableCell className="px-3.5 py-2.5">
            <Skeleton className="h-5 w-14 rounded-full" />
          </TableCell>
          <TableCell className="px-3.5 py-2.5">
            <Skeleton className="h-4 w-24" />
          </TableCell>
          <TableCell className="px-3.5 py-2.5 text-right">
            <Skeleton className="ml-auto h-6 w-20" />
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

function CacheMonitorPage() {
  const t = useTranslations("operations");
  const { formatBytes, formatDuration, formatNumber, formatTtl } = useAdminFormat();
  const canDeleteCache = useHasPermission(PERMISSIONS.MONITOR_CACHE_DELETE);
  const [selectedNamespace, setSelectedNamespace] = useState<CacheNamespaceId>("authz");
  const [cursor, setCursor] = useState("0");
  const [cursorHistory, setCursorHistory] = useState<string[]>([]);
  const [keyword, setKeyword] = useState("");
  const [draftKeyword, setDraftKeyword] = useState("");
  const [inspectTarget, setInspectTarget] = useState<CacheKeyItem | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copiedValue, setCopiedValue] = useState(false);
  const deleteConfirm = useConfirmAction<CacheConfirmAction>();

  const overviewQuery = $api.useQuery("get", "/api/monitor/cache/overview");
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
  const isRefreshing = overviewQuery.isFetching || keysQuery.isFetching;
  const batchNumber = cursorHistory.length + 1;

  const hitRateTone = resolveHitRateTone(overview?.hitRatePercent);
  const memoryPeakRatio = overview
    ? computePeakMemoryRatio(overview.usedMemoryBytes, overview.usedMemoryPeakBytes)
    : null;
  const previewFormat = valueQuery.data ? detectPreviewFormat(valueQuery.data.preview) : "text";

  const selectNamespace = (next: CacheNamespaceId) => {
    setSelectedNamespace(next);
    setCursor("0");
    setCursorHistory([]);
    setKeyword("");
    setDraftKeyword("");
  };

  const clearFilter = () => {
    setDraftKeyword("");
    setKeyword("");
    setCursor("0");
    setCursorHistory([]);
  };

  const openInspector = (item: CacheKeyItem) => {
    setInspectTarget(item);
    setCopiedValue(false);
    setSheetOpen(true);
  };

  const handleCopyKey = async (displayKey: string) => {
    try {
      await navigator.clipboard.writeText(displayKey);
      setCopiedKey(displayKey);
      toast.success(t("cacheKeyCopied", { key: displayKey }));
      window.setTimeout(() => {
        setCopiedKey((current) => (current === displayKey ? null : current));
      }, 1800);
    } catch {
      toast.error(t("stackCopyFailed"));
    }
  };

  const handleCopyValue = async (preview: string) => {
    try {
      await navigator.clipboard.writeText(preview);
      setCopiedValue(true);
      toast.success(t("cacheValueCopied"));
      window.setTimeout(() => setCopiedValue(false), 1800);
    } catch {
      toast.error(t("stackCopyFailed"));
    }
  };

  return (
    <AdminPage
      actions={
        <RefreshButton
          onRefresh={() => {
            void overviewQuery.refetch();
            void keysQuery.refetch();
          }}
          refreshing={isRefreshing}
        />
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

      {/* Redis runtime KPI strip */}
      {overviewQuery.isPending && !overview ? (
        <CacheKpiSkeleton />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <CacheKpiCard
            icon={ServerStack01Icon}
            label={t("redisVersionUptime")}
            subtext={t("cacheUptime", {
              duration: overview ? formatDuration(overview.uptimeSeconds) : "-",
            })}
            value={overview ? `v${overview.redisVersion}` : "-"}
          />
          <CacheKpiCard
            icon={RamMemoryIcon}
            label={t("memoryUsagePeak")}
            progress={memoryPeakRatio}
            subtext={t("peakMemory", {
              value: overview ? formatBytes(overview.usedMemoryPeakBytes) : "-",
            })}
            value={overview ? formatBytes(overview.usedMemoryBytes) : "-"}
          />
          <CacheKpiCard
            icon={Database01Icon}
            label={t("keysInDatabaseConnections")}
            subtext={t("cacheActivity", {
              clients: overview ? formatNumber(overview.connectedClients) : "-",
              ops: overview?.instantaneousOpsPerSec ?? 0,
            })}
            value={overview ? formatNumber(overview.totalKeys) : "-"}
          />
          <CacheKpiCard
            icon={Activity01Icon}
            label={t("cacheHitRate")}
            progress={
              overview?.hitRatePercent !== null && overview?.hitRatePercent !== undefined
                ? overview.hitRatePercent
                : null
            }
            progressClassName={resolveHitRateProgressClass(hitRateTone)}
            subtext={t("cacheHitsAndMisses", {
              hits: overview?.keyspaceHits ?? 0,
              misses: overview?.keyspaceMisses ?? 0,
            })}
            value={
              overview?.hitRatePercent !== null && overview?.hitRatePercent !== undefined
                ? formatNumber(overview.hitRatePercent / 100, {
                    style: "percent",
                    maximumFractionDigits: 2,
                  })
                : t("noStatisticsAvailable")
            }
            valueClassName={resolveHitRateTextClass(hitRateTone)}
          />
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[296px_minmax(0,1fr)] lg:items-start">
        {/* Controlled namespace directory */}
        <aside className="rounded-xl border bg-card p-3 shadow-xs lg:sticky lg:top-4">
          <div className="mb-2 flex items-center justify-between px-2 py-1">
            <span className="text-xs font-medium text-muted-foreground">
              {t("managedNamespaces")}
            </span>
            {namespaces.length > 0 ? (
              <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground tabular-nums">
                {formatNumber(namespaces.length)}
              </span>
            ) : null}
          </div>

          {overviewQuery.isPending && namespaces.length === 0 ? (
            <NamespaceListSkeleton />
          ) : (
            <div className="space-y-1">
              {namespaces.map((spec) => {
                const active = spec.id === selectedNamespace;
                const NamespaceIcon = NAMESPACE_ICONS[spec.id] ?? Database01Icon;
                return (
                  <button
                    aria-current={active ? "true" : undefined}
                    className={cn(
                      "group relative w-full rounded-lg border p-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      active
                        ? "border-border bg-muted/70 shadow-2xs"
                        : "border-transparent hover:bg-muted/45",
                    )}
                    key={spec.id}
                    onClick={() => selectNamespace(spec.id)}
                    type="button"
                  >
                    {active ? (
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-2.5 left-0 w-0.5 rounded-r-full bg-primary"
                      />
                    ) : null}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            "inline-flex size-6 shrink-0 items-center justify-center rounded-md transition-colors",
                            active
                              ? "bg-background text-foreground shadow-2xs"
                              : "bg-muted/70 text-muted-foreground group-hover:text-foreground",
                          )}
                        >
                          <HugeiconsIcon icon={NamespaceIcon} size={13} strokeWidth={1.8} />
                        </span>
                        <span className="truncate text-sm font-medium text-foreground">
                          {spec.label}
                        </span>
                      </div>
                      {spec.readOnly || spec.sensitive ? (
                        <div className="flex shrink-0 items-center gap-1">
                          {spec.readOnly ? (
                            <DictBadge className="gap-1 px-1.5 text-[10px]" variant="secondary">
                              <HugeiconsIcon icon={LockIcon} size={10} strokeWidth={2} />
                              {t("readOnly")}
                            </DictBadge>
                          ) : null}
                          {spec.sensitive ? (
                            <DictBadge className="gap-1 px-1.5 text-[10px]" variant="warning">
                              <HugeiconsIcon icon={Shield01Icon} size={10} strokeWidth={2} />
                              {t("redacted")}
                            </DictBadge>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    <div className="mt-1.5 pl-8">
                      <code className="inline-block rounded-sm bg-muted/80 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {spec.prefix}*
                      </code>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                        {spec.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Cursor-paginated SCAN key browser */}
        <section className="space-y-4 rounded-xl border bg-card p-4 shadow-xs">
          {/* Panel header */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 pb-3.5">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold tracking-tight">
                  {activeNamespaceSpec?.label ?? t("cacheKeys")}
                </h2>
                {activeNamespaceSpec ? (
                  <code className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs font-normal text-muted-foreground">
                    {activeNamespaceSpec.prefix}*
                  </code>
                ) : null}
                {activeNamespaceSpec?.sensitive ? (
                  <DictBadge className="gap-1" variant="warning">
                    <HugeiconsIcon icon={Shield01Icon} size={11} strokeWidth={2} />
                    {t("redacted")}
                  </DictBadge>
                ) : null}
              </div>
              {activeNamespaceSpec?.description ? (
                <p className="text-xs text-muted-foreground">{activeNamespaceSpec.description}</p>
              ) : null}
            </div>

            <Can permission={PERMISSIONS.MONITOR_CACHE_DELETE}>
              {activeNamespaceSpec && !activeNamespaceSpec.readOnly ? (
                <Button
                  onClick={() =>
                    deleteConfirm.request({ kind: "namespace", spec: activeNamespaceSpec })
                  }
                  size="sm"
                  type="button"
                  variant="destructive"
                >
                  <HugeiconsIcon icon={Delete02Icon} size={14} strokeWidth={1.8} />
                  {t("clearNamespace")}
                </Button>
              ) : activeNamespaceSpec?.readOnly ? (
                <DictBadge className="gap-1.5 py-1" variant="secondary">
                  <HugeiconsIcon icon={LockIcon} size={12} strokeWidth={2} />
                  {t("protectedReadOnlyNamespace")}
                </DictBadge>
              ) : null}
            </Can>
          </div>

          {/* Search & filter toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <form
              className="flex flex-1 flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setCursor("0");
                setCursorHistory([]);
                setKeyword(draftKeyword.trim());
              }}
            >
              <div className="relative w-full max-w-xs">
                <HugeiconsIcon
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                  icon={Search01Icon}
                  size={14}
                  strokeWidth={1.8}
                />
                <Input
                  aria-label={t("filterKeysInThisNamespace")}
                  className="h-8 pr-7 pl-8 text-xs md:text-xs"
                  onChange={(event) => setDraftKeyword(event.target.value)}
                  placeholder={t("filterByKeyName")}
                  type="text"
                  value={draftKeyword}
                />
                {draftKeyword ? (
                  <button
                    aria-label={t("cacheClearFilter")}
                    className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    onClick={clearFilter}
                    type="button"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={2} />
                  </button>
                ) : null}
              </div>
              <Button size="sm" type="submit" variant="outline">
                {t("scan")}
              </Button>
            </form>

            {keyword ? (
              <div className="flex items-center gap-1.5">
                <DictBadge variant="info">{t("cacheFilteredBy", { keyword })}</DictBadge>
                <Button onClick={clearFilter} size="xs" type="button" variant="ghost">
                  {t("cacheClearFilter")}
                </Button>
              </div>
            ) : null}
          </div>

          {keysQuery.isError ? (
            <QueryErrorAlert
              message={t("cacheScanFailed")}
              onRetry={() => void keysQuery.refetch()}
            />
          ) : null}

          <div
            className={cn(
              "overflow-hidden rounded-xl border border-border/70 transition-opacity",
              keysQuery.isFetching && !keysQuery.isPending && "opacity-60",
            )}
          >
            <Table className="text-xs">
              <TableHeader>
                <TableRow className="border-border/70 bg-muted/40 text-[11px] text-muted-foreground hover:bg-muted/40">
                  <TableHead className="h-9 px-3.5 py-2 text-muted-foreground">
                    {t("cacheKey")}
                  </TableHead>
                  <TableHead className="h-9 w-24 px-3.5 py-2 text-muted-foreground">
                    {t("type")}
                  </TableHead>
                  <TableHead className="h-9 w-36 px-3.5 py-2 text-muted-foreground">
                    {t("remainingTtl")}
                  </TableHead>
                  <TableHead className="h-9 w-32 px-3.5 py-2 text-right text-muted-foreground">
                    {t("actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {keysQuery.isPending ? (
                  <KeysTableSkeleton />
                ) : keyItems.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell className="p-0" colSpan={4}>
                      <Empty className="border-0 py-10">
                        <EmptyHeader>
                          <EmptyMedia variant="icon">
                            <HugeiconsIcon icon={Key01Icon} size={18} strokeWidth={1.8} />
                          </EmptyMedia>
                          <EmptyTitle className="text-sm font-medium">{t("cacheKeys")}</EmptyTitle>
                          <EmptyDescription className="text-xs">
                            {keysQuery.data?.hasMore
                              ? t("noMatchingKeysInBatch")
                              : t("noMatchingKeysInNamespace")}
                          </EmptyDescription>
                        </EmptyHeader>
                        {keysQuery.data?.hasMore || keyword ? (
                          <EmptyContent className="flex-row justify-center gap-2">
                            {keyword ? (
                              <Button
                                onClick={clearFilter}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                {t("cacheClearFilter")}
                              </Button>
                            ) : null}
                            {keysQuery.data?.hasMore ? (
                              <Button
                                onClick={() => {
                                  if (!keysQuery.data?.hasMore) return;
                                  setCursorHistory((list) => [...list, cursor]);
                                  setCursor(keysQuery.data.nextCursor);
                                }}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                {t("scanNextBatch")}
                                <HugeiconsIcon
                                  icon={ArrowRight01Icon}
                                  size={14}
                                  strokeWidth={1.8}
                                />
                              </Button>
                            ) : null}
                          </EmptyContent>
                        ) : null}
                      </Empty>
                    </TableCell>
                  </TableRow>
                ) : (
                  keyItems.map((item) => {
                    const ttlTone = resolveTtlTone(item.ttlSeconds);
                    const isCopied = copiedKey === item.displayKey;
                    return (
                      <TableRow className="group hover:bg-muted/30" key={item.key}>
                        <TableCell className="max-w-md px-3.5 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <button
                              className="min-w-0 truncate text-left font-mono text-xs text-foreground hover:text-primary hover:underline focus-visible:underline focus-visible:outline-none"
                              onClick={() => openInspector(item)}
                              title={item.displayKey}
                              type="button"
                            >
                              {item.displayKey}
                            </button>
                            <button
                              aria-label={t("cacheCopyKey")}
                              className={cn(
                                "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                                isCopied
                                  ? "text-emerald-600 opacity-100 dark:text-emerald-400"
                                  : "opacity-0 group-hover:opacity-100",
                              )}
                              onClick={() => void handleCopyKey(item.displayKey)}
                              title={t("cacheCopyKey")}
                              type="button"
                            >
                              <HugeiconsIcon
                                icon={isCopied ? Tick02Icon : Copy01Icon}
                                size={13}
                                strokeWidth={1.8}
                              />
                            </button>
                          </div>
                        </TableCell>
                        <TableCell className="px-3.5 py-2.5">
                          <DictBadge variant={resolveRedisTypeBadgeVariant(item.type)}>
                            {item.type}
                          </DictBadge>
                        </TableCell>
                        <TableCell
                          className={cn(
                            "px-3.5 py-2.5 font-mono whitespace-nowrap tabular-nums",
                            resolveTtlTextClass(ttlTone),
                          )}
                        >
                          {formatTtl(item.ttlSeconds)}
                        </TableCell>
                        <TableCell
                          aria-label={t("cacheKeyActions")}
                          className="px-3.5 py-2.5 text-right"
                        >
                          <DataTableRowActions
                            actions={[
                              {
                                id: "inspect",
                                label: t("viewValue"),
                                onSelect: openInspector,
                              },
                              { type: "separator" },
                              {
                                id: "delete",
                                label: t("delete"),
                                menuIcon: rowActionIcons.delete,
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
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>

          {/* SCAN cursor footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-3 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-2 tabular-nums">
              <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                {t("cacheBatchNumber", { batch: batchNumber })}
              </span>
              <span>
                {t.rich("scanBatch", {
                  cursor,
                  count: keyItems.length,
                  code: (chunks) => (
                    <code className="rounded-sm bg-muted/70 px-1 py-0.5 font-mono text-[11px] text-foreground">
                      {chunks}
                    </code>
                  ),
                })}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                disabled={cursor === "0" && cursorHistory.length === 0}
                onClick={() => {
                  setCursor("0");
                  setCursorHistory([]);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <HugeiconsIcon icon={RotateLeft01Icon} size={13} strokeWidth={1.8} />
                {t("backToStart")}
              </Button>
              <Button
                disabled={cursorHistory.length === 0}
                onClick={() => {
                  const prev = cursorHistory[cursorHistory.length - 1] ?? "0";
                  setCursorHistory((list) => list.slice(0, -1));
                  setCursor(prev);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <HugeiconsIcon icon={ArrowLeft01Icon} size={13} strokeWidth={1.8} />
                {t("previousBatch")}
              </Button>
              <Button
                disabled={!keysQuery.data?.hasMore}
                onClick={() => {
                  if (!keysQuery.data?.hasMore) return;
                  setCursorHistory((list) => [...list, cursor]);
                  setCursor(keysQuery.data.nextCursor);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("scanNextBatch")}
                <HugeiconsIcon icon={ArrowRight01Icon} size={13} strokeWidth={1.8} />
              </Button>
            </div>
          </div>
        </section>
      </div>

      {/* Redacted value inspector sheet */}
      <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
        <SheetContent className="w-full sm:max-w-xl" side="right">
          <SheetHeader>
            <SheetTitle>{t("cacheKeyDetails")}</SheetTitle>
            <SheetDescription className="sr-only">{t("cacheKeyDetails")}</SheetDescription>
            {inspectTarget ? (
              <div className="mt-1.5 flex items-center gap-2 rounded-lg border bg-muted/40 px-2.5 py-1.5">
                <code
                  className="min-w-0 flex-1 truncate font-mono text-xs text-foreground"
                  title={inspectTarget.displayKey}
                >
                  {inspectTarget.displayKey}
                </code>
                <Button
                  aria-label={t("cacheCopyKey")}
                  className="size-6 shrink-0"
                  onClick={() => void handleCopyKey(inspectTarget.displayKey)}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <HugeiconsIcon
                    className={cn(
                      copiedKey === inspectTarget.displayKey &&
                        "text-emerald-600 dark:text-emerald-400",
                    )}
                    icon={copiedKey === inspectTarget.displayKey ? Tick02Icon : Copy01Icon}
                    size={13}
                    strokeWidth={1.8}
                  />
                </Button>
              </div>
            ) : null}

            {inspectTarget ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <RefreshButton
                  onRefresh={() => valueQuery.refetch()}
                  refreshing={valueQuery.isFetching}
                  size="xs"
                />
                {canDeleteCache && !activeNamespaceSpec?.readOnly ? (
                  <Button
                    onClick={() => deleteConfirm.request({ kind: "key", item: inspectTarget })}
                    size="xs"
                    type="button"
                    variant="destructive"
                  >
                    <HugeiconsIcon icon={Delete02Icon} size={12} strokeWidth={1.8} />
                    {t("delete")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </SheetHeader>

          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-4 p-6 text-xs">
              {valueQuery.isPending ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-3 rounded-xl border bg-muted/20 p-3.5">
                    {[0, 1, 2].map((idx) => (
                      <div className="space-y-1.5" key={idx}>
                        <Skeleton className="h-3 w-16" />
                        <Skeleton className="h-4 w-20" />
                      </div>
                    ))}
                  </div>
                  <Skeleton className="h-56 w-full rounded-xl" />
                </div>
              ) : valueQuery.isError ? (
                <QueryErrorAlert
                  message={t("cacheValueLoadFailed")}
                  onRetry={() => void valueQuery.refetch()}
                />
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-3 rounded-xl border bg-muted/20 p-3.5">
                    <div>
                      <div className="text-[11px] text-muted-foreground">{t("dataType")}</div>
                      <div className="mt-1">
                        <DictBadge variant={resolveRedisTypeBadgeVariant(valueQuery.data.type)}>
                          {valueQuery.data.type}
                        </DictBadge>
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-muted-foreground">{t("remainingTtl")}</div>
                      <div
                        className={cn(
                          "mt-1 font-mono font-medium tabular-nums",
                          resolveTtlTextClass(resolveTtlTone(valueQuery.data.ttlSeconds)),
                        )}
                      >
                        {formatTtl(valueQuery.data.ttlSeconds)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-muted-foreground">{t("originalSize")}</div>
                      <div className="mt-1 font-mono font-medium tabular-nums">
                        {formatBytes(valueQuery.data.sizeBytes)}
                      </div>
                    </div>
                  </div>

                  {valueQuery.data.redacted ? (
                    <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-amber-900 dark:text-amber-200">
                      <HugeiconsIcon
                        className="mt-0.5 shrink-0"
                        icon={Shield01Icon}
                        size={14}
                        strokeWidth={1.8}
                      />
                      <span>{t("cacheValueRedacted")}</span>
                    </div>
                  ) : null}

                  {valueQuery.data.truncated ? (
                    <div className="flex items-start gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3.5 py-2.5 text-sky-900 dark:text-sky-200">
                      <HugeiconsIcon
                        className="mt-0.5 shrink-0"
                        icon={InformationCircleIcon}
                        size={14}
                        strokeWidth={1.8}
                      />
                      <span>{t("cacheValueTruncated")}</span>
                    </div>
                  ) : null}

                  <div className="overflow-hidden rounded-xl border bg-muted/25">
                    <div className="flex items-center justify-between border-b border-border/70 bg-muted/40 px-3.5 py-2">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-muted-foreground">
                          {t("cacheValuePreview")}
                        </span>
                        <span className="rounded-sm bg-background px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground uppercase">
                          {previewFormat}
                        </span>
                      </div>
                      <Button
                        onClick={() => void handleCopyValue(valueQuery.data.preview)}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        <HugeiconsIcon
                          className={cn(copiedValue && "text-emerald-600 dark:text-emerald-400")}
                          icon={copiedValue ? Tick02Icon : Copy01Icon}
                          size={12}
                          strokeWidth={1.8}
                        />
                        {t("cacheCopyValue")}
                      </Button>
                    </div>
                    <ScrollArea className="max-h-[460px]">
                      <pre className="p-3.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">
                        {valueQuery.data.preview}
                      </pre>
                    </ScrollArea>
                  </div>
                </>
              )}
            </div>
          </ScrollArea>
        </SheetContent>
      </Sheet>

      <ConfirmActionDialog
        confirmText={(action) =>
          action.kind === "namespace" ? t("confirmClearingNamespace") : t("confirmDeletion")
        }
        controller={deleteConfirm}
        description={(action) =>
          action.kind === "namespace"
            ? t("confirmClearCacheNamespace", {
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
