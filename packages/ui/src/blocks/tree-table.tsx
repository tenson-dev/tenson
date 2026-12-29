"use client";

import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { CellContext, CellData, HeaderContext, RowData } from "@tanstack/react-table";
import { cn } from "cn";
import type { ReactNode } from "react";

import { Button } from "../components/button";
import { uiLanguage, useUiLocale } from "../lib/locale";
import { useDataTable, useOptionalDataTable } from "./data-table/context";
import type { DataTableColumnDef, DataTableFeatures, DataTableRow } from "./data-table/features";
import { DATA_TABLE_LABELS, resolveRowLabel, type RowLabel } from "./data-table/labels";

const DEFAULT_TREE_INDENT_PX = 20;

export interface TreeTableCellProps<TData extends RowData> {
  row: DataTableRow<TData>;
  children: ReactNode;
  indentSize?: number;
  rowLabel?: RowLabel<DataTableRow<TData>>;
  expandLabel?: string;
  collapseLabel?: string;
  className?: string;
}

export function TreeTableCell<TData extends RowData>({
  children,
  className,
  collapseLabel,
  expandLabel,
  indentSize = DEFAULT_TREE_INDENT_PX,
  row,
  rowLabel,
}: TreeTableCellProps<TData>) {
  const ctx = useOptionalDataTable<TData>();
  const canExpand = row.getCanExpand();
  const isExpanded = row.getIsExpanded();
  const name = canExpand ? resolveRowLabel(rowLabel, row) : undefined;
  const locale = useUiLocale();
  // 独立单元格未设置行名时保留原有的英文操作名。
  const labels = ctx?.labels ?? DATA_TABLE_LABELS[name ? uiLanguage(locale) : "en"];
  const resolvedExpandLabel =
    expandLabel ?? (name ? labels.expandNamedRow(name) : labels.expandRow);
  const resolvedCollapseLabel =
    collapseLabel ?? (name ? labels.collapseNamedRow(name) : labels.collapseRow);

  return (
    <div
      className={cn("flex items-center gap-1.5 text-start", className)}
      data-depth={row.depth > 0 ? row.depth : undefined}
      data-slot="tree-table-cell"
      style={{ paddingInlineStart: `${row.depth * indentSize}px` }}
    >
      {canExpand ? (
        <Button
          aria-expanded={isExpanded}
          aria-label={isExpanded ? resolvedCollapseLabel : resolvedExpandLabel}
          data-expanded={isExpanded ? "" : undefined}
          data-slot="tree-table-expand-trigger"
          onClick={(event) => {
            event.stopPropagation();
            row.toggleExpanded();
          }}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <HugeiconsIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
              isExpanded ? "rotate-90" : "rtl:rotate-180",
            )}
            icon={ArrowRight01Icon}
            strokeWidth={2}
          />
        </Button>
      ) : (
        <span aria-hidden="true" className="inline-block size-6 shrink-0" />
      )}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
    </div>
  );
}
TreeTableCell.displayName = "TreeTableCell";

function TreeColumnHeader<TData extends RowData>({
  header,
  showExpandAll,
}: {
  header: ReactNode;
  showExpandAll: boolean;
}) {
  const { labels, table } = useDataTable<TData>();
  if (!showExpandAll || !table.getCanSomeRowsExpand()) {
    return <>{header}</>;
  }
  const allExpanded = table.getIsAllRowsExpanded();
  return (
    <div className="flex items-center gap-1.5">
      <Button
        aria-expanded={allExpanded}
        aria-label={allExpanded ? labels.collapseAllRows : labels.expandAllRows}
        data-expanded={allExpanded ? "" : undefined}
        data-slot="tree-table-expand-all"
        onClick={() => table.toggleAllRowsExpanded(!allExpanded)}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <HugeiconsIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
            allExpanded ? "rotate-90" : "rtl:rotate-180",
          )}
          icon={ArrowRight01Icon}
          strokeWidth={2}
        />
      </Button>
      <span>{header}</span>
    </div>
  );
}

export interface CreateTreeColumnOptions<TData extends RowData, TValue extends CellData = unknown> {
  id?: string;
  accessorKey?: Extract<keyof TData, string>;
  accessorFn?: (row: TData, index: number) => TValue;
  header: string | ((context: HeaderContext<DataTableFeatures, TData, TValue>) => ReactNode);
  cell?: (context: CellContext<DataTableFeatures, TData, TValue>) => ReactNode;
  indentSize?: number;
  rowLabel?: RowLabel<DataTableRow<TData>>;
  expandLabel?: string;
  collapseLabel?: string;
  showExpandAll?: boolean;
  enableHiding?: boolean;
  enableSorting?: boolean;
  size?: number;
  minSize?: number;
  maxSize?: number;
}

export function createTreeColumn<TData extends RowData, TValue extends CellData = unknown>(
  options: CreateTreeColumnOptions<TData, TValue>,
): DataTableColumnDef<TData, TValue> {
  const {
    accessorFn,
    accessorKey,
    cell,
    collapseLabel,
    enableHiding = false,
    enableSorting = false,
    expandLabel,
    header,
    id,
    indentSize = DEFAULT_TREE_INDENT_PX,
    maxSize,
    minSize,
    rowLabel,
    showExpandAll = false,
    size,
  } = options;

  const shared = {
    cell: (context: CellContext<DataTableFeatures, TData, TValue>) => (
      <TreeTableCell
        collapseLabel={collapseLabel}
        expandLabel={expandLabel}
        indentSize={indentSize}
        row={context.row}
        rowLabel={rowLabel}
      >
        {cell ? cell(context) : String(context.getValue() ?? "")}
      </TreeTableCell>
    ),
    enableHiding,
    enableSorting,
    header:
      typeof header === "function"
        ? header
        : () => <TreeColumnHeader<TData> header={header} showExpandAll={showExpandAll} />,
    ...(size !== undefined ? { size } : {}),
    ...(minSize !== undefined ? { minSize } : {}),
    ...(maxSize !== undefined ? { maxSize } : {}),
  };

  if (accessorFn) {
    return {
      ...shared,
      id: id ?? (typeof header === "string" ? header : "tree"),
      accessorFn,
    };
  }
  if (accessorKey) {
    return {
      ...shared,
      ...(id ? { id } : {}),
      accessorKey,
    };
  }
  return {
    ...shared,
    id: id ?? (typeof header === "string" ? header : "tree"),
  };
}
