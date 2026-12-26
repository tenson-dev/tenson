import {
  Copy01Icon,
  Delete02Icon,
  InformationCircleIcon,
  Shield01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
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
import { toast } from "@tenson/ui/components/toast";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { useAdminFormat } from "../../../lib/i18n/format";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { RefreshButton } from "../../feedback/refresh-button";
import {
  detectPreviewFormat,
  resolveRedisTypeBadgeVariant,
  resolveTtlTextClass,
  resolveTtlTone,
} from "../cache-monitor-helpers";
import type { CacheKeyItem, KeyActionProps } from "./types";

export function useCacheInspector() {
  const [inspectTarget, setInspectTarget] = useState<CacheKeyItem | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [copiedValue, setCopiedValue] = useState(false);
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

  const openInspector = (item: CacheKeyItem) => {
    setInspectTarget(item);
    setCopiedValue(false);
    setSheetOpen(true);
  };

  return {
    inspectTarget,
    setInspectTarget,
    sheetOpen,
    setSheetOpen,
    copiedValue,
    setCopiedValue,
    valueQuery,
    openInspector,
  };
}

export function CacheKeyInspector({
  inspector,
  activeNamespaceSpec,
  canDeleteCache,
  copiedKey,
  handleCopyKey,
  deleteConfirm,
}: KeyActionProps & {
  inspector: ReturnType<typeof useCacheInspector>;
}) {
  const { inspectTarget, sheetOpen, setSheetOpen, copiedValue, setCopiedValue, valueQuery } =
    inspector;
  const { formatBytes, formatTtl } = useAdminFormat();
  const t = useTranslations("operations");
  const previewFormat = valueQuery.data ? detectPreviewFormat(valueQuery.data.preview) : "text";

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

        <SheetBody className="space-y-4 text-xs">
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
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
