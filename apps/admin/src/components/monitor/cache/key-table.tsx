import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  Key01Icon,
  LockIcon,
  RotateLeft01Icon,
  Search01Icon,
  Shield01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { PERMISSIONS } from "@tenson/shared";
import { DataTableRowActions } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tenson/ui/components/empty";
import { Input } from "@tenson/ui/components/input";
import { Skeleton } from "@tenson/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tenson/ui/components/table";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { useAdminFormat } from "../../../lib/i18n/format";
import { Can } from "../../auth/can";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { rowActionIcons } from "../../table/row-action-icons";
import {
  resolveRedisTypeBadgeVariant,
  resolveTtlTextClass,
  resolveTtlTone,
} from "../cache-monitor-helpers";
import type { CacheNamespaceId, KeyActionProps, CacheKeyItem } from "./types";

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

export function useCacheKeys(selectedNamespace: CacheNamespaceId) {
  const [cursor, setCursor] = useState("0");
  const [cursorHistory, setCursorHistory] = useState<string[]>([]);
  const [keyword, setKeyword] = useState("");
  const [draftKeyword, setDraftKeyword] = useState("");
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
  const clearFilter = () => {
    setDraftKeyword("");
    setKeyword("");
    setCursor("0");
    setCursorHistory([]);
  };

  return {
    cursor,
    setCursor,
    cursorHistory,
    setCursorHistory,
    keyword,
    setKeyword,
    draftKeyword,
    setDraftKeyword,
    keysQuery,
    clearFilter,
  };
}

export function CacheKeyTable({
  keys,
  openInspector,
  activeNamespaceSpec,
  canDeleteCache,
  copiedKey,
  handleCopyKey,
  deleteConfirm,
}: KeyActionProps & {
  keys: ReturnType<typeof useCacheKeys>;
  openInspector: (item: CacheKeyItem) => void;
}) {
  const {
    cursor,
    setCursor,
    cursorHistory,
    setCursorHistory,
    keyword,
    setKeyword,
    draftKeyword,
    setDraftKeyword,
    keysQuery,
    clearFilter,
  } = keys;
  const { formatTtl } = useAdminFormat();
  const t = useTranslations("operations");
  const keyItems = keysQuery.data?.items ?? [];
  const batchNumber = cursorHistory.length + 1;
  return (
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
              <Button
                size={null}
                variant={null}
                aria-label={t("cacheClearSearch")}
                className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm border-0 text-base font-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:[box-shadow:none]! focus-visible:[outline-style:auto] active:not-aria-[haspopup]:-translate-y-1/2"
                onClick={clearFilter}
                type="button"
              >
                <HugeiconsIcon aria-hidden className="size-3" icon={Cancel01Icon} strokeWidth={2} />
              </Button>
            ) : null}
          </div>
          <Button size="sm" type="submit" variant="outline">
            {t("scan")}
          </Button>
        </form>

        {keyword ? (
          <div className="flex items-center gap-1.5">
            <DictBadge variant="info">{t("cacheFilteredBy", { keyword })}</DictBadge>
            <Button
              aria-label={t("cacheClearKeyFilter")}
              onClick={clearFilter}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("cacheClearFilter")}
            </Button>
          </div>
        ) : null}
      </div>

      {keysQuery.isError ? (
        <QueryErrorAlert message={t("cacheScanFailed")} onRetry={() => void keysQuery.refetch()} />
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
            ) : (
              keyItems.map((item, index) => {
                // 脱敏后的键名可能相同，批次内用行号区分，不能把操作句柄放进可访问名称。
                const rowLabel = `${item.displayKey} (#${index + 1})`;
                const ttlTone = resolveTtlTone(item.ttlSeconds);
                const isCopied = copiedKey === item.key;
                return (
                  <TableRow className="group hover:bg-muted/30" key={item.key}>
                    <TableCell className="max-w-md px-3.5 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <Button
                          size={null}
                          variant={null}
                          aria-label={`${t("cacheKey")} ${rowLabel}`}
                          className="block min-w-0 shrink truncate rounded-none border-0 text-left font-mono text-xs font-normal text-foreground transition-none hover:text-primary hover:underline focus-visible:underline focus-visible:[box-shadow:none]! focus-visible:outline-none active:not-aria-[haspopup]:translate-y-0"
                          onClick={() => openInspector(item)}
                          title={item.displayKey}
                          type="button"
                        >
                          {item.displayKey}
                        </Button>
                        <Button
                          size={null}
                          variant={null}
                          aria-label={`${t("cacheCopyKey")} ${rowLabel}`}
                          className={cn(
                            "inline-flex size-6 shrink-0 items-center justify-center rounded-md border-0 font-normal text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:not-aria-[haspopup]:translate-y-0",
                            isCopied
                              ? "text-emerald-600 opacity-100 dark:text-emerald-400"
                              : "opacity-0 group-hover:opacity-100",
                          )}
                          onClick={() => void handleCopyKey(item)}
                          title={t("cacheCopyKey")}
                          type="button"
                        >
                          <HugeiconsIcon
                            aria-hidden
                            className="size-[13px]"
                            icon={isCopied ? Tick02Icon : Copy01Icon}
                            strokeWidth={1.8}
                          />
                        </Button>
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
                        rowLabel={rowLabel}
                      />
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        {!keysQuery.isPending && keyItems.length === 0 ? (
          <div className="border-t border-border/70">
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
                      aria-label={t("cacheClearShowAll")}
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
                      <HugeiconsIcon icon={ArrowRight01Icon} size={14} strokeWidth={1.8} />
                    </Button>
                  ) : null}
                </EmptyContent>
              ) : null}
            </Empty>
          </div>
        ) : null}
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
  );
}
