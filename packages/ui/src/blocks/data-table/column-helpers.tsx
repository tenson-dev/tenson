"use client";

import {
  ArrowRight01Icon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  SortByDown01Icon,
  SortByUp01Icon,
  Sorting01Icon,
  ViewOffIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { CellData, RowData, Table as CoreTable } from "@tanstack/react-table";
import { cn } from "cn";
import { type ComponentProps, type ReactNode, useId } from "react";

import { Button, buttonVariants } from "../../components/button";
import { Checkbox } from "../../components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu";
import { uiLanguage, useUiLocale } from "../../lib/locale";
import { useDataTable, useOptionalDataTable } from "./context";
import {
  isDataTableToolColumn,
  type DataTableColumn,
  type DataTableColumnDef,
  type DataTableFeatures,
  type DataTableRow,
} from "./features";
import { DATA_TABLE_LABELS, resolveRowLabel, type RowLabel } from "./labels";

const SELECTION_COLUMN_DEFAULT_SIZE = 44;
const EXPAND_COLUMN_DEFAULT_SIZE = 44;
const ACTIONS_COLUMN_MENU_SIZE = 56;
const ACTIONS_COLUMN_INLINE_SIZE = 160;
const DEFAULT_TREE_INDENT_PX = 20;

export interface CreateSelectionColumnOptions<TData extends RowData = RowData> {
  /**
   * Column identifier.
   * @default "select"
   */
  id?: string;
  /**
   * Column width in pixels.
   * @default 44
   */
  size?: number;
  /**
   * Whether the header checkbox toggles only the current page or all filtered rows.
   * @default "page"
   */
  selectAllScope?: "page" | "all";
  /**
   * Custom aria-label for the header select-all checkbox.
   */
  selectAllLabel?: string;
  /**
   * Custom aria-label for each row checkbox.
   */
  selectRowLabel?: string | ((item: TData) => string);
}

const SelectionHeaderCell = <TData extends RowData>({
  selectAllLabel,
  selectAllScope,
  table,
}: {
  table: CoreTable<DataTableFeatures, TData>;
  selectAllScope: "page" | "all";
  selectAllLabel?: string;
}) => {
  const { labels } = useDataTable<TData>();
  const id = useId();

  if (table.options.enableMultiRowSelection === false) {
    return null;
  }

  const pageOnly = selectAllScope === "page";
  const rows = pageOnly ? table.getPaginatedRowModel() : table.getFilteredRowModel();
  const allSelected =
    selectAllScope === "all" ? table.getIsAllRowsSelected() : table.getIsAllPageRowsSelected();
  const someSelected =
    selectAllScope === "all" ? table.getIsSomeRowsSelected() : table.getIsSomePageRowsSelected();

  let checked: boolean | "indeterminate" = false;
  if (allSelected) {
    checked = true;
  } else if (someSelected) {
    checked = "indeterminate";
  }

  const handleCheckedChange = (next: boolean | "indeterminate") => {
    const isChecked = next === true;
    if (selectAllScope === "all") {
      table.toggleAllRowsSelected(isChecked);
    } else {
      table.toggleAllPageRowsSelected(isChecked);
    }
  };

  return (
    <label className="inline-flex items-center justify-center" htmlFor={id}>
      <Checkbox
        id={id}
        aria-label={selectAllLabel ?? (pageOnly ? labels.selectAllPageRows : labels.selectAllRows)}
        checked={checked}
        disabled={!rows.flatRows.some((row) => row.getCanSelect())}
        onCheckedChange={handleCheckedChange}
      />
    </label>
  );
};

const SelectionRowCell = <TData extends RowData>({
  row,
  selectRowLabel,
}: {
  row: DataTableRow<TData>;
  selectRowLabel?: CreateSelectionColumnOptions<TData>["selectRowLabel"];
}) => {
  const { labels } = useDataTable<TData>();
  const id = useId();
  const canSelect = row.getCanSelect();
  const isSelected = row.getIsSelected();
  const isSomeSubSelected = !isSelected && row.getIsSomeSelected();

  let checked: boolean | "indeterminate" = false;
  if (isSelected) {
    checked = true;
  } else if (isSomeSubSelected) {
    checked = "indeterminate";
  }

  return (
    <label className="inline-flex items-center justify-center" htmlFor={id}>
      <Checkbox
        id={id}
        aria-label={
          typeof selectRowLabel === "function"
            ? selectRowLabel(row.original)
            : (selectRowLabel ?? labels.selectRow)
        }
        checked={checked}
        disabled={!canSelect}
        onCheckedChange={(next) => {
          row.toggleSelected(next === true);
        }}
      />
    </label>
  );
};

/**
 * Helper that constructs a ready-to-use row selection column using the shared
 * `Checkbox` (including indeterminate header and sub-row states).
 */
export const createSelectionColumn = <TData extends RowData>(
  options: CreateSelectionColumnOptions<TData> = {},
): DataTableColumnDef<TData, unknown> => {
  const {
    id = "select",
    selectAllLabel,
    selectAllScope = "page",
    selectRowLabel,
    size = SELECTION_COLUMN_DEFAULT_SIZE,
  } = options;

  return {
    cell: ({ row }) => <SelectionRowCell row={row} selectRowLabel={selectRowLabel} />,
    enableColumnFilter: false,
    enableGlobalFilter: false,
    enableHiding: false,
    enableResizing: false,
    enableSorting: false,
    header: ({ table }) => (
      <SelectionHeaderCell
        selectAllLabel={selectAllLabel}
        selectAllScope={selectAllScope}
        table={table}
      />
    ),
    id,
    maxSize: size,
    meta: {
      align: "center",
      cellClassName: "w-11 px-2",
      headerClassName: "w-11 px-2",
      label: (labels) => labels.selectAllRows,
      toolColumn: true,
    },
    minSize: size,
    size,
  };
};

export interface CreateExpandColumnOptions<TData extends RowData = RowData> {
  rowLabel?: RowLabel<DataTableRow<TData>>;
  /**
   * Column identifier.
   * @default "expand"
   */
  id?: string;
  /**
   * Column width in pixels.
   * @default 44
   */
  size?: number;
  /**
   * Renders an expand/collapse-all toggle button in the column header.
   * @default false
   */
  showExpandAll?: boolean;
  /**
   * Per-depth horizontal indentation in pixels for hierarchical tree rows.
   * @default 20
   */
  indentSize?: number;
}

const ExpandHeaderCell = <TData extends RowData>({
  table,
}: {
  table: CoreTable<DataTableFeatures, TData>;
}) => {
  const { labels } = useDataTable<TData>();
  if (!table.getCanSomeRowsExpand()) {
    return null;
  }

  const allExpanded = table.getIsAllRowsExpanded();

  return (
    <Button
      size={null}
      variant={null}
      aria-expanded={allExpanded}
      aria-label={allExpanded ? labels.collapseAllRows : labels.expandAllRows}
      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm border-0 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:not-aria-[haspopup]:translate-y-0"
      data-expanded={allExpanded ? "" : undefined}
      data-slot="data-table-expand-all"
      onClick={() => {
        table.toggleAllRowsExpanded(!allExpanded);
      }}
      type="button"
    >
      <HugeiconsIcon
        aria-hidden
        icon={ArrowRight01Icon}
        strokeWidth={2}
        className={cn(
          "size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none",
          allExpanded && "rotate-90",
        )}
      />
    </Button>
  );
};

const ExpandRowCell = <TData extends RowData>({
  indentSize,
  row,
  rowLabel,
}: {
  row: DataTableRow<TData>;
  rowLabel?: RowLabel<DataTableRow<TData>>;
  indentSize: number;
}) => {
  const { labels } = useDataTable<TData>();
  const canExpand = row.getCanExpand();
  const isExpanded = row.getIsExpanded();
  const indentStyle =
    row.depth > 0 ? { paddingInlineStart: `${row.depth * indentSize}px` } : undefined;

  if (!canExpand) {
    return <span className="inline-flex size-6 items-center justify-center" style={indentStyle} />;
  }

  const name = resolveRowLabel(rowLabel, row);
  const expand = name ? labels.expandNamedRow(name) : labels.expandRow;
  const collapse = name ? labels.collapseNamedRow(name) : labels.collapseRow;
  return (
    <span className="inline-flex items-center" style={indentStyle}>
      <Button
        size={null}
        variant={null}
        aria-expanded={isExpanded}
        aria-label={isExpanded ? collapse : expand}
        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm border-0 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:not-aria-[haspopup]:translate-y-0"
        data-expanded={isExpanded ? "" : undefined}
        data-slot="data-table-expand-trigger"
        onClick={(event) => {
          event.stopPropagation();
          row.toggleExpanded();
        }}
        type="button"
      >
        <HugeiconsIcon
          aria-hidden
          icon={ArrowRight01Icon}
          strokeWidth={2}
          className={cn(
            "size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none",
            isExpanded && "rotate-90",
          )}
        />
      </Button>
    </span>
  );
};

/**
 * Helper that constructs a row expansion / tree disclosure column supporting
 * both detail panels (`renderSubComponent`) and nested sub-rows (`getSubRows`).
 */
export const createExpandColumn = <TData extends RowData>(
  options: CreateExpandColumnOptions<TData> = {},
): DataTableColumnDef<TData, unknown> => {
  const {
    id = "expand",
    indentSize = DEFAULT_TREE_INDENT_PX,
    rowLabel,
    showExpandAll = false,
    size = EXPAND_COLUMN_DEFAULT_SIZE,
  } = options;

  return {
    cell: ({ row }) => <ExpandRowCell indentSize={indentSize} row={row} rowLabel={rowLabel} />,
    enableColumnFilter: false,
    enableGlobalFilter: false,
    enableHiding: false,
    enableResizing: false,
    enableSorting: false,
    header: showExpandAll ? ({ table }) => <ExpandHeaderCell table={table} /> : () => null,
    id,
    maxSize: size * 2,
    meta: {
      align: "center",
      cellClassName: "w-11 px-2",
      headerClassName: "w-11 px-2",
      label: (labels) => labels.expandRow,
      toolColumn: true,
    },
    minSize: size,
    size,
  };
};

export interface DataTableColumnHeaderProps<
  TData extends RowData,
  TValue extends CellData = unknown,
> {
  /**
   * TanStack Table v9 column instance.
   */
  column: DataTableColumn<TData, TValue>;
  /**
   * Header display title.
   */
  title: ReactNode;
  /**
   * Interaction mode: `"toggle"` cycles sort direction on click; `"menu"` opens a dropdown with sort, pin, and hide actions.
   * @default "toggle"
   */
  mode?: "toggle" | "menu";
  /**
   * Custom class name for the header control.
   */
  className?: string;
}

const renderSortIcon = (sorted: false | "asc" | "desc") => {
  if (sorted === "asc") {
    return (
      <HugeiconsIcon
        aria-hidden
        icon={SortByUp01Icon}
        strokeWidth={2}
        className="size-3.5 shrink-0 text-foreground"
      />
    );
  }
  if (sorted === "desc") {
    return (
      <HugeiconsIcon
        aria-hidden
        icon={SortByDown01Icon}
        strokeWidth={2}
        className="size-3.5 shrink-0 text-foreground"
      />
    );
  }
  return (
    <HugeiconsIcon
      aria-hidden
      icon={Sorting01Icon}
      strokeWidth={2}
      className="size-3.5 shrink-0 text-muted-foreground/70"
    />
  );
};

const ALIGN_JUSTIFY_CLASS_MAP = {
  center: "justify-center",
  left: "justify-start",
  right: "justify-end",
} as const;

interface ColumnHeaderMenuProps<TData extends RowData, TValue extends CellData> {
  column: DataTableColumn<TData, TValue>;
  title: ReactNode;
  alignJustifyClass: string;
  className?: string;
}

const ColumnHeaderMenu = <TData extends RowData, TValue extends CellData>({
  alignJustifyClass,
  className,
  column,
  title,
}: ColumnHeaderMenuProps<TData, TValue>) => {
  const { labels, table } = useDataTable<TData>();
  const canSort = column.getCanSort();
  const canPin = column.getCanPin();
  const canHide = column.getCanHide();
  const canHideWithoutEmptyingData =
    isDataTableToolColumn(column.columnDef.meta) ||
    table
      .getVisibleLeafColumns()
      .some(
        (candidate) =>
          candidate.id !== column.id && !isDataTableToolColumn(candidate.columnDef.meta),
      );
  const sorted = column.getIsSorted();
  const pinned = column.getIsPinned();

  return (
    <div
      className={cn("inline-flex items-center gap-1", alignJustifyClass, className)}
      data-slot="data-table-column-header"
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              className="-mx-2 h-7 gap-1 px-2 text-xs font-medium"
              size="sm"
              variant="ghost"
            />
          }
        >
          <span>{title}</span>
          {canSort ? renderSortIcon(sorted) : null}
          {pinned ? (
            <HugeiconsIcon
              aria-hidden
              icon={PinIcon}
              strokeWidth={2}
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : null}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {canSort ? (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  column.toggleSorting(false);
                }}
              >
                <HugeiconsIcon aria-hidden icon={SortByUp01Icon} strokeWidth={2} />

                {labels.sortAsc}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  column.toggleSorting(true);
                }}
              >
                <HugeiconsIcon aria-hidden icon={SortByDown01Icon} strokeWidth={2} />

                {labels.sortDesc}
              </DropdownMenuItem>
              {sorted ? (
                <DropdownMenuItem
                  onSelect={() => {
                    column.clearSorting();
                  }}
                >
                  <HugeiconsIcon aria-hidden icon={Sorting01Icon} strokeWidth={2} />

                  {labels.clearSort}
                </DropdownMenuItem>
              ) : null}
            </>
          ) : null}
          {canSort && (canPin || canHide) ? <DropdownMenuSeparator /> : null}
          {canPin ? (
            <>
              {pinned === "start" ? null : (
                <DropdownMenuItem
                  onSelect={() => {
                    column.pin("start");
                  }}
                >
                  <HugeiconsIcon aria-hidden icon={PinIcon} strokeWidth={2} />

                  {labels.pinStart}
                </DropdownMenuItem>
              )}
              {pinned === "end" ? null : (
                <DropdownMenuItem
                  onSelect={() => {
                    column.pin("end");
                  }}
                >
                  <HugeiconsIcon aria-hidden icon={PinIcon} strokeWidth={2} />

                  {labels.pinEnd}
                </DropdownMenuItem>
              )}
              {pinned ? (
                <DropdownMenuItem
                  onSelect={() => {
                    column.pin(false);
                  }}
                >
                  <HugeiconsIcon aria-hidden icon={PinOffIcon} strokeWidth={2} />

                  {labels.unpin}
                </DropdownMenuItem>
              ) : null}
            </>
          ) : null}
          {canPin && canHide ? <DropdownMenuSeparator /> : null}
          {canHide ? (
            <DropdownMenuItem
              disabled={!canHideWithoutEmptyingData}
              onSelect={() => {
                column.toggleVisibility(false);
              }}
            >
              <HugeiconsIcon aria-hidden icon={ViewOffIcon} strokeWidth={2} />

              {labels.hideColumn}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};

/**
 * Interactive column header with sorting indicator and optional column action menu
 * (sort ascending/descending, pin to start/end, unpin, hide).
 */
export const DataTableColumnHeader = <TData extends RowData, TValue extends CellData = unknown>({
  className,
  column,
  mode = "toggle",
  title,
}: DataTableColumnHeaderProps<TData, TValue>) => {
  const canSort = column.getCanSort();
  const canPin = column.getCanPin();
  const canHide = column.getCanHide();
  const sorted = column.getIsSorted();
  const sortIndex = column.getSortIndex();
  const align = column.columnDef.meta?.align ?? "left";
  const alignJustifyClass = ALIGN_JUSTIFY_CLASS_MAP[align];

  if (!canSort && (mode === "toggle" || (!canPin && !canHide))) {
    return (
      <div
        className={cn("inline-flex items-center gap-1.5", alignJustifyClass, className)}
        data-slot="data-table-column-header"
      >
        <span>{title}</span>
      </div>
    );
  }

  if (mode === "menu") {
    return (
      <ColumnHeaderMenu
        alignJustifyClass={alignJustifyClass}
        className={className}
        column={column}
        title={title}
      />
    );
  }

  return (
    <Button
      size={null}
      variant={null}
      className={cn(
        "-mx-1.5 inline-flex cursor-pointer items-center gap-1.5 rounded-sm border-0 px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground active:not-aria-[haspopup]:translate-y-0",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        alignJustifyClass,
        className,
      )}
      data-slot="data-table-column-header"
      data-sort={sorted || undefined}
      onClick={(event) => {
        const handler = column.getToggleSortingHandler();
        handler?.(event);
      }}
      type="button"
    >
      <span>{title}</span>
      {renderSortIcon(sorted)}
      {sorted && sortIndex > 0 ? (
        <span className="text-[10px] text-muted-foreground tabular-nums">{sortIndex + 1}</span>
      ) : null}
    </Button>
  );
};
DataTableColumnHeader.displayName = "DataTableColumnHeader";

export interface DataTableRowActionItem<
  TData extends RowData = RowData,
  TRow = DataTableRow<TData>,
> {
  type?: "item";
  /**
   * Optional stable key (defaults to `label` + index).
   */
  id?: string;
  /**
   * Visible label for the action button or menu item.
   */
  label: string;
  /**
   * Optional leading icon.
   */
  icon?: ReactNode;
  // 其他操作因权限隐藏后，此项可能移到行内。menuIcon 只替换菜单中的图标。
  menuIcon?: ReactNode;
  /**
   * Optional keyboard shortcut hint displayed inside the overflow menu.
   */
  shortcut?: string;
  /**
   * Marks the action as destructive (danger styling in both inline buttons and menu items).
   * @default false
   */
  destructive?: boolean;
  /**
   * Disables the action; accepts a boolean or a per-row predicate.
   * @default false
   */
  disabled?: boolean | ((row: TRow) => boolean);
  /**
   * Hides the action; accepts a boolean or a per-row predicate.
   * @default false
   */
  hidden?: boolean | ((row: TRow) => boolean);
  /**
   * Explicitly pins the action inline (`true`) or forces it into the overflow menu (`false`). When omitted, falls back to `maxInline`.
   */
  inline?: boolean;
  /**
   * Button visual variant when rendered inline.
   * @default "ghost"
   */
  variant?: ComponentProps<typeof Button>["variant"];
  /**
   * Action callback receiving the current row. Returning a Promise automatically activates `Button`'s pending protection when rendered inline.
   */
  onSelect: (row: TRow) => unknown;
}

export interface DataTableRowActionSeparator {
  type: "separator";
  id?: string;
}

export type DataTableRowAction<TData extends RowData = RowData, TRow = DataTableRow<TData>> =
  | DataTableRowActionItem<TData, TRow>
  | DataTableRowActionSeparator;

export type DataTableRowActionsInput<TData extends RowData = RowData, TRow = DataTableRow<TData>> =
  | readonly DataTableRowAction<TData, TRow>[]
  | ((row: TRow) => readonly DataTableRowAction<TData, TRow>[]);

export interface DataTableRowActionsProps<
  TData extends RowData = RowData,
  TRow = DataTableRow<TData>,
> {
  /**
   * Optional fallback rendered when a row has zero visible actions (e.g. a `"受保护"` label).
   */
  emptyContent?: ReactNode | ((row: TRow) => ReactNode);
  /**
   * Current TanStack Table v9 row instance, or a plain row record when used outside `<DataTable>`.
   */
  row: TRow;
  rowLabel?: RowLabel<TRow>;
  /**
   * Action list or per-row resolver returning actions and optional separators.
   */
  actions: DataTableRowActionsInput<TData, TRow>;
  /**
   * Maximum number of actions rendered as inline buttons before collapsing the rest into an overflow `⋯` menu.
   * @default 0
   */
  maxInline?: number;
  /**
   * Accessible label for the overflow menu trigger button (defaults to `labels.rowActions`).
   */
  triggerLabel?: string;
  locale?: string;
  /**
   * Horizontal alignment of the overflow menu relative to its trigger.
   * @default "end"
   */
  align?: "start" | "center" | "end";
  /**
   * Custom class name for the row actions wrapper.
   */
  className?: string;
}

interface ResolvedActionItem<TData extends RowData, TRow = DataTableRow<TData>> {
  key: string;
  item: DataTableRowActionItem<TData, TRow>;
  disabled: boolean;
}

type ResolvedMenuEntry<TData extends RowData, TRow = DataTableRow<TData>> =
  | {
      kind: "item";
      key: string;
      item: DataTableRowActionItem<TData, TRow>;
      disabled: boolean;
    }
  | { kind: "separator"; key: string };

const resolveBooleanFlag = <TRow,>(
  flag: boolean | ((row: TRow) => boolean) | undefined,
  row: TRow,
): boolean => (typeof flag === "function" ? flag(row) : Boolean(flag));

const cleanMenuSeparators = <TData extends RowData, TRow = DataTableRow<TData>>(
  entries: readonly ResolvedMenuEntry<TData, TRow>[],
): ResolvedMenuEntry<TData, TRow>[] => {
  const cleaned: ResolvedMenuEntry<TData, TRow>[] = [];
  for (const entry of entries) {
    if (entry.kind === "separator") {
      const previous = cleaned.at(-1);
      if (!previous || previous.kind === "separator") {
        continue;
      }
    }
    cleaned.push(entry);
  }
  while (cleaned.at(-1)?.kind === "separator") {
    cleaned.pop();
  }
  return cleaned;
};

const partitionRowActions = <TData extends RowData, TRow = DataTableRow<TData>>(
  actionsInput: DataTableRowActionsInput<TData, TRow>,
  row: TRow,
  maxInline: number,
): {
  inlineItems: ResolvedActionItem<TData, TRow>[];
  menuEntries: ResolvedMenuEntry<TData, TRow>[];
} => {
  const rawActions = typeof actionsInput === "function" ? actionsInput(row) : actionsInput;
  const inlineItems: ResolvedActionItem<TData, TRow>[] = [];
  const rawMenuEntries: ResolvedMenuEntry<TData, TRow>[] = [];
  let autoInlineCount = 0;

  for (const [index, entry] of rawActions.entries()) {
    if (entry.type === "separator") {
      rawMenuEntries.push({
        key: entry.id ?? `sep-${index}`,
        kind: "separator",
      });
      continue;
    }

    if (resolveBooleanFlag(entry.hidden, row)) {
      continue;
    }

    const disabled = resolveBooleanFlag(entry.disabled, row);
    const key = entry.id ?? `${entry.label}-${index}`;
    const shouldRenderInline =
      entry.inline === true || (entry.inline !== false && autoInlineCount < maxInline);

    if (shouldRenderInline) {
      if (entry.inline !== true) {
        autoInlineCount += 1;
      }
      inlineItems.push({ disabled, item: entry, key });
    } else {
      rawMenuEntries.push({ disabled, item: entry, key, kind: "item" });
    }
  }

  return {
    inlineItems,
    menuEntries: cleanMenuSeparators(rawMenuEntries),
  };
};

/**
 * Adaptive row actions control supporting inline action buttons, automatic
 * overflow folding into a `⋯` dropdown menu (`maxInline`), dynamic per-row
 * `hidden`/`disabled` predicates, and `destructive` styling.
 */
export const DataTableRowActions = <TData extends RowData = RowData, TRow = DataTableRow<TData>>({
  actions,
  align = "end",
  className,
  emptyContent,
  locale,
  maxInline = 0,
  row,
  rowLabel,
  triggerLabel,
}: DataTableRowActionsProps<TData, TRow>) => {
  const dataTable = useOptionalDataTable<TData>();
  const language = uiLanguage(useUiLocale(locale));
  const labels = dataTable?.labels ?? DATA_TABLE_LABELS[language];
  const { inlineItems, menuEntries } = partitionRowActions(actions, row, Math.max(0, maxInline));

  if (inlineItems.length === 0 && menuEntries.length === 0) {
    if (emptyContent === undefined) return null;
    return typeof emptyContent === "function" ? emptyContent(row) : emptyContent;
  }

  const name = resolveRowLabel(rowLabel, row);
  return (
    <div
      className={cn("inline-flex items-center justify-end gap-1", className)}
      data-slot="data-table-row-actions"
    >
      {inlineItems.map(({ disabled, item, key }) => {
        const useGhostDangerStyle = Boolean(item.destructive) && item.variant === undefined;

        return (
          <Button
            aria-label={name ? labels.rowAction(item.label, name) : undefined}
            className={cn(
              "h-7 px-2 text-xs",
              useGhostDangerStyle &&
                "text-destructive not-data-disabled:not-data-pending:hover:bg-destructive/10 not-data-disabled:not-data-pending:hover:text-destructive",
            )}
            disabled={disabled}
            key={key}
            onClick={() => item.onSelect(row)}
            size="sm"
            variant={item.variant ?? "ghost"}
          >
            {item.icon}
            <span>{item.label}</span>
          </Button>
        );
      })}

      {menuEntries.length > 0 ? (
        <DropdownMenu>
          {/* MenuTrigger 已注册为可操作菜单，嵌套 Button 会在快照里重名。 */}
          <DropdownMenuTrigger
            aria-label={triggerLabel ?? (name ? labels.rowActionsFor(name) : labels.rowActions)}
            className={cn(buttonVariants({ size: "icon-sm", variant: "ghost" }), "size-7")}
          >
            <HugeiconsIcon
              aria-hidden
              icon={MoreHorizontalIcon}
              strokeWidth={2}
              className="size-4"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align={align}
            className="w-max max-w-[min(20rem,var(--available-width))] min-w-32 p-1 text-start whitespace-normal"
          >
            {menuEntries.map((entry) => {
              if (entry.kind === "separator") {
                return <DropdownMenuSeparator className="mx-1.5 my-1 bg-border" key={entry.key} />;
              }

              return (
                <DropdownMenuItem
                  className={cn(
                    "min-h-8 cursor-pointer gap-2 px-2.5 py-1.5 pointer-coarse:min-h-10",
                    "focus-visible:inset-ring-1 focus-visible:inset-ring-current/75",
                    // 红色高亮底会降低文字对比度，混入前景色可随主题加深或提亮图文。
                    "data-[variant=destructive]:focus:text-[color:color-mix(in_oklab,var(--destructive)_88%,var(--foreground))] data-[variant=destructive]:*:[svg]:text-inherit",
                  )}
                  variant={entry.item.destructive ? "destructive" : "default"}
                  disabled={entry.disabled}
                  key={entry.key}
                  onSelect={() => {
                    entry.item.onSelect(row);
                  }}
                >
                  {entry.item.menuIcon ?? entry.item.icon}
                  <span className="wrap-anywhere">{entry.item.label}</span>
                  {entry.item.shortcut ? (
                    <DropdownMenuShortcut className="whitespace-nowrap">
                      {entry.item.shortcut}
                    </DropdownMenuShortcut>
                  ) : null}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
};
DataTableRowActions.displayName = "DataTableRowActions";

export interface CreateActionsColumnOptions<TData extends RowData = RowData> {
  /**
   * Column identifier.
   * @default "actions"
   */
  id?: string;
  /**
   * Custom header content. Omit to display `labels.actionsColumn`, or pass `null` for an unlabeled header.
   */
  header?: ReactNode;
  /**
   * Base width in pixels. The column grows to fit the visible actions and cell padding.
   */
  size?: number;
  /**
   * Action list or per-row resolver returning actions and optional separators.
   */
  actions: DataTableRowActionsInput<TData>;
  rowLabel?: RowLabel<DataTableRow<TData>>;
  /**
   * Maximum number of actions rendered inline before folding the remainder into the `⋯` menu.
   * @default 0
   */
  maxInline?: number;
  /**
   * Accessible label for the overflow menu trigger button.
   */
  triggerLabel?: string;
  /**
   * Horizontal alignment of the overflow menu relative to its trigger.
   * @default "end"
   */
  align?: "start" | "center" | "end";
  /**
   * Optional fallback content when a row resolves zero visible actions (e.g. `"受保护"`).
   */
  emptyContent?: ReactNode | ((row: DataTableRow<TData>) => ReactNode);
  /**
   * Allows hiding the actions column via `DataTableViewOptions`.
   * @default false
   */
  enableHiding?: boolean;
  /**
   * Allows resizing the actions column.
   * @default false
   */
  enableResizing?: boolean;
}

const ActionColumnContent = ({ id, children }: { id: string; children?: ReactNode }) => {
  const { labels, registerActionContent } = useDataTable();
  const content = children === undefined ? labels.actionsColumn : children;
  if (!registerActionContent || content === null) return content;

  // 测量内容的自然宽度，避免固定列宽反过来限制测量结果。
  return (
    <div
      className="inline-flex w-max shrink-0 items-center align-middle"
      data-action-column={id}
      ref={registerActionContent}
    >
      {content}
    </div>
  );
};

/**
 * Helper that constructs a right-aligned row actions column supporting pure
 * `⋯` dropdown menus (`maxInline = 0`) and hybrid inline + overflow layouts
 * (`maxInline >= 1`). Pairs seamlessly with `defaultColumnPinning={{ end: ["actions"] }}`.
 */
export const createActionsColumn = <TData extends RowData>(
  options: CreateActionsColumnOptions<TData>,
): DataTableColumnDef<TData, unknown> => {
  const {
    actions,
    align = "end",
    emptyContent,
    enableHiding = false,
    enableResizing = false,
    header,
    id = "actions",
    maxInline = 0,
    rowLabel,
    size = maxInline > 0 ? ACTIONS_COLUMN_INLINE_SIZE : ACTIONS_COLUMN_MENU_SIZE,
    triggerLabel,
  } = options;

  return {
    cell: ({ row }) => (
      <ActionColumnContent id={id}>
        <DataTableRowActions
          actions={actions}
          align={align}
          emptyContent={emptyContent}
          maxInline={maxInline}
          row={row}
          rowLabel={rowLabel}
          triggerLabel={triggerLabel}
        />
      </ActionColumnContent>
    ),
    enableColumnFilter: false,
    enableGlobalFilter: false,
    enableHiding,
    enableResizing,
    enableSorting: false,
    header: () => <ActionColumnContent id={id}>{header}</ActionColumnContent>,
    id,
    meta: {
      align: "right",
      cellClassName: "whitespace-nowrap",
      headerClassName: "whitespace-nowrap",
      label: typeof header === "string" ? header : (labels) => labels.actionsColumn,
      toolColumn: true,
    },
    minSize: ACTIONS_COLUMN_MENU_SIZE,
    size,
  };
};
