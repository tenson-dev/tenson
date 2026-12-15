"use client";

import {
  ArrowLeft01Icon,
  ArrowLeftDoubleIcon,
  ArrowRight01Icon,
  ArrowRightDoubleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Pagination as PaginationRoot,
  PaginationFirst,
  PaginationLast,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@ui-sdk/react/pagination";
import { cn } from "cn";
import type { ComponentPropsWithoutRef } from "react";

import { Button } from "../../components/button";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
} from "../../components/pagination";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/select";
import { useDataTable } from "./context";

export interface DataTablePaginationProps extends ComponentPropsWithoutRef<"div"> {
  /**
   * Available page size options shown in the page size selector.
   */
  pageSizeOptions?: readonly number[];
  /**
   * Shows the rows-per-page selector.
   * @default true
   */
  showPageSizeSelector?: boolean;
  /**
   * Shows the first/last page jump buttons in addition to previous/next.
   * @default false
   */
  showFirstLast?: boolean;
  /**
   * Shows the record range or selection count summary on the left.
   * @default true
   */
  showSummary?: boolean;
}

export const DataTablePagination = ({
  className,
  pageSizeOptions,
  showFirstLast = false,
  showPageSizeSelector = true,
  showSummary = true,
  ...props
}: DataTablePaginationProps) => {
  const { labels, locale, pageSizeOptions: contextPageSizeOptions, table } = useDataTable();
  const numberFormat = new Intl.NumberFormat(locale);

  const resolvedPageSizeOptions = pageSizeOptions ?? contextPageSizeOptions;
  const pageSizeItems = resolvedPageSizeOptions.map((optionSize) => ({
    label: numberFormat.format(optionSize),
    value: String(optionSize),
  }));
  const { pageIndex, pageSize } = table.state.pagination;
  const isFinitePageSize = Number.isFinite(pageSize);
  const totalRows = table.getRowCount();
  const rawPageCount = table.getPageCount();
  const safePageCount = Math.max(1, rawPageCount > 0 ? rawPageCount : 1);
  const currentPage = Math.min(pageIndex + 1, safePageCount);
  const visibleRowCount = table.getRowModel().rows.length;

  const startIndex =
    totalRows === 0 || visibleRowCount === 0
      ? 0
      : pageIndex * (isFinitePageSize ? pageSize : totalRows) + 1;
  const endIndex =
    totalRows === 0 || visibleRowCount === 0
      ? 0
      : Math.min(startIndex + visibleRowCount - 1, totalRows);

  const selectedCount = table.getSelectedRowIds().length;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 font-sans text-xs text-foreground",
        className,
      )}
      data-slot="data-table-pagination"
      {...props}
    >
      {showSummary ? (
        <div
          className="flex flex-wrap items-center gap-2 text-muted-foreground tabular-nums"
          data-slot="data-table-pagination-summary"
        >
          <span>
            {totalRows > 0 && visibleRowCount > 0
              ? labels.showingRange(startIndex, endIndex, totalRows)
              : labels.noResultsSummary}
          </span>
          {selectedCount > 0 ? (
            <span className="font-medium text-foreground">
              ({labels.selectedCount(selectedCount, totalRows)})
            </span>
          ) : null}
        </div>
      ) : (
        <div />
      )}

      <div className="flex flex-wrap items-center gap-3">
        {showPageSizeSelector && isFinitePageSize && resolvedPageSizeOptions.length > 0 ? (
          <div className="flex items-center gap-2">
            <span className="whitespace-nowrap text-muted-foreground">{labels.rowsPerPage}</span>
            <Select
              items={pageSizeItems}
              onValueChange={(nextValue) => {
                const parsed = Number(nextValue);
                if (Number.isFinite(parsed) && parsed > 0) {
                  table.setPageSize(parsed);
                }
              }}
              value={String(pageSize)}
            >
              <SelectTrigger aria-label={labels.rowsPerPage} className="w-18" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {pageSizeItems.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <PaginationRoot
          aria-label={labels.paginationLabel}
          onPageChange={(nextPage) => {
            table.setPageIndex(nextPage - 1);
          }}
          page={currentPage}
          pageCount={safePageCount}
          render={<Pagination className="w-auto max-w-full" />}
        >
          <PaginationList render={<PaginationContent className="flex-wrap" />}>
            {({ items }) => (
              <>
                {showFirstLast ? (
                  <PaginationItem>
                    <PaginationFirst
                      aria-label={labels.firstPage}
                      render={<Button size="icon-sm" variant="outline" />}
                    >
                      <HugeiconsIcon
                        aria-hidden
                        className="rtl:rotate-180"
                        icon={ArrowLeftDoubleIcon}
                        strokeWidth={2}
                      />
                    </PaginationFirst>
                  </PaginationItem>
                ) : null}
                <PaginationItem>
                  <PaginationPrevious
                    aria-label={labels.previousPage}
                    render={<Button size="icon-sm" variant="outline" />}
                  >
                    <HugeiconsIcon
                      aria-hidden
                      className="rtl:rotate-180"
                      icon={ArrowLeft01Icon}
                      strokeWidth={2}
                    />
                  </PaginationPrevious>
                </PaginationItem>
                {items.map((item) => (
                  <PaginationItem key={item}>
                    {typeof item === "number" ? (
                      <PaginationLink
                        aria-label={labels.pageNumber(item)}
                        page={item}
                        render={
                          <Button
                            size="icon-sm"
                            variant={item === currentPage ? "outline" : "ghost"}
                          />
                        }
                      >
                        {numberFormat.format(item)}
                      </PaginationLink>
                    ) : (
                      <PaginationEllipsis className="size-8" />
                    )}
                  </PaginationItem>
                ))}
                <PaginationItem>
                  <PaginationNext
                    aria-label={labels.nextPage}
                    render={<Button size="icon-sm" variant="outline" />}
                  >
                    <HugeiconsIcon
                      aria-hidden
                      className="rtl:rotate-180"
                      icon={ArrowRight01Icon}
                      strokeWidth={2}
                    />
                  </PaginationNext>
                </PaginationItem>
                {showFirstLast ? (
                  <PaginationItem>
                    <PaginationLast
                      aria-label={labels.lastPage}
                      render={<Button size="icon-sm" variant="outline" />}
                    >
                      <HugeiconsIcon
                        aria-hidden
                        className="rtl:rotate-180"
                        icon={ArrowRightDoubleIcon}
                        strokeWidth={2}
                      />
                    </PaginationLast>
                  </PaginationItem>
                ) : null}
              </>
            )}
          </PaginationList>
        </PaginationRoot>
      </div>
    </div>
  );
};
DataTablePagination.displayName = "DataTablePagination";
