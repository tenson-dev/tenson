import { HardDriveIcon, Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Input } from "@tenson/ui/components/input";
import { Progress } from "@tenson/ui/components/progress";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tenson/ui/components/table";
import { cn } from "@tenson/ui/lib/utils";
import { useMemo } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../../lib/i18n/format";
import {
  type DiskSortKey,
  filterAndSortDisks,
  resolveProgressIndicatorClass,
  resolveSeverityTextClass,
  resolveUsageSeverity,
} from "../server-monitor-helpers";
import type { ServerNode } from "./use-server-monitor";

export function DiskFilesystems({
  data,
  formatPercent,
  diskKeyword,
  setDiskKeyword,
  diskSortBy,
  setDiskSortBy,
}: {
  data: ServerNode;
  formatPercent: (value: number) => string;
  diskKeyword: string;
  setDiskKeyword: (keyword: string) => void;
  diskSortBy: DiskSortKey;
  setDiskSortBy: (key: DiskSortKey) => void;
}) {
  const t = useTranslations("operations");
  const { formatBytes } = useAdminFormat();
  const visibleDisks = useMemo(
    () => (data ? filterAndSortDisks(data.disks, diskKeyword, diskSortBy) : []),
    [data, diskKeyword, diskSortBy],
  );

  return (
    <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <HugeiconsIcon
            className="text-muted-foreground"
            icon={HardDriveIcon}
            size={16}
            strokeWidth={1.8}
          />
          <h2 className="text-sm font-semibold">{t("diskUsage")}</h2>
          <span className="text-xs text-muted-foreground tabular-nums">
            {diskKeyword.trim()
              ? t("diskMountFilteredCount", {
                  visible: visibleDisks.length,
                  total: data?.disks.length ?? 0,
                })
              : t("diskMountCount", { count: data?.disks.length ?? 0 })}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <HugeiconsIcon
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
              icon={Search01Icon}
              size={13}
              strokeWidth={1.8}
            />
            <Input
              aria-label={t("diskFilterSearchLabel")}
              className="h-8 w-56 pl-8 text-xs md:text-xs"
              onChange={(event) => setDiskKeyword(event.target.value)}
              placeholder={t("diskFilterPlaceholder")}
              type="search"
              value={diskKeyword}
            />
          </div>

          <SegmentedControl<DiskSortKey>
            aria-label={t("diskSortOrder")}
            onValueChange={(next) => {
              if (next) setDiskSortBy(next);
            }}
            size="sm"
            value={diskSortBy}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="usage">{t("diskSortByUsage")}</SegmentedControlItem>
            <SegmentedControlItem value="size">{t("diskSortBySize")}</SegmentedControlItem>
            <SegmentedControlItem value="mount">{t("diskSortByMount")}</SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border/70">
        <ScrollArea className="max-h-[420px]">
          <Table className="text-xs">
            <TableHeader className="sticky top-0 z-10 bg-muted/80 backdrop-blur-xs">
              <TableRow className="border-border/70 text-[11px] text-muted-foreground hover:bg-transparent">
                <TableHead className="h-9 px-3 py-2 text-muted-foreground">
                  {t("mountPath")}
                </TableHead>
                <TableHead className="h-9 px-3 py-2 text-muted-foreground">
                  {t("fileSystem")}
                </TableHead>
                <TableHead className="h-9 px-3 py-2 whitespace-nowrap text-muted-foreground">
                  {t("type")}
                </TableHead>
                <TableHead className="h-9 px-3 py-2 text-right whitespace-nowrap text-muted-foreground">
                  {t("usedTotal")}
                </TableHead>
                <TableHead className="h-9 px-3 py-2 text-right whitespace-nowrap text-muted-foreground">
                  {t("available")}
                </TableHead>
                <TableHead className="h-9 w-44 px-3 py-2 whitespace-nowrap text-muted-foreground">
                  {t("usage")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleDisks.map((disk) => {
                const diskSeverity = resolveUsageSeverity(disk.usagePercent);
                return (
                  <TableRow className="hover:bg-muted/30" key={`${disk.mount}:${disk.fs}`}>
                    <TableCell
                      className="max-w-[260px] truncate px-3 py-2.5 font-mono font-medium"
                      title={disk.mount}
                    >
                      {disk.mount}
                    </TableCell>
                    <TableCell
                      className="max-w-[200px] truncate px-3 py-2.5 font-mono text-muted-foreground"
                      title={disk.fs}
                    >
                      {disk.fs}
                    </TableCell>
                    <TableCell className="px-3 py-2.5 whitespace-nowrap">
                      <DictBadge variant="secondary">{disk.type}</DictBadge>
                    </TableCell>
                    <TableCell className="px-3 py-2.5 text-right font-mono whitespace-nowrap tabular-nums">
                      <span>{formatBytes(disk.usedBytes)}</span>
                      <span className="mx-1 text-muted-foreground">/</span>
                      <span className="text-muted-foreground">{formatBytes(disk.sizeBytes)}</span>
                    </TableCell>
                    <TableCell className="px-3 py-2.5 text-right font-mono whitespace-nowrap text-muted-foreground tabular-nums">
                      {formatBytes(disk.availableBytes)}
                    </TableCell>
                    <TableCell
                      aria-label={t("diskUsageValue", {
                        percent: formatPercent(disk.usagePercent),
                      })}
                      className="px-3 py-2.5 whitespace-nowrap"
                    >
                      <div className="flex items-center gap-2.5">
                        <Progress
                          aria-label={t("diskUsageMount", { mount: disk.mount })}
                          className={cn(
                            "w-24 shrink-0 [&_[data-slot=progress-track]]:h-1.5",
                            resolveProgressIndicatorClass(diskSeverity),
                          )}
                          value={Math.min(100, disk.usagePercent)}
                        />
                        <span
                          className={cn(
                            "w-12 text-right font-mono font-medium tabular-nums",
                            resolveSeverityTextClass(diskSeverity),
                          )}
                        >
                          {formatPercent(disk.usagePercent)}
                        </span>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {!data || data.disks.length === 0 ? (
            <div className="border-t border-border/70 px-3 py-8 text-center text-xs text-muted-foreground">
              {t("noDiskMountsAvailable")}
            </div>
          ) : visibleDisks.length === 0 ? (
            <div className="border-t border-border/70 px-3 py-8 text-center text-xs text-muted-foreground">
              {t("noMatchingDiskMounts")}
            </div>
          ) : null}
        </ScrollArea>
      </div>
    </section>
  );
}
