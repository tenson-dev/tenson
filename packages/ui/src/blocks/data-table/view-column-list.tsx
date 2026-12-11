"use client";

import { ArrowDown01Icon, ArrowUp01Icon, DragDropVerticalIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { RowData } from "@tanstack/react-table";
import {
  createChange,
  createReorder,
  definePrimitive,
  type ChangeDetails,
  type ReorderDraft,
  type ReorderReason,
} from "@ui-sdk/core";
import { createParts, usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { cn } from "cn";
import { useId, useMemo } from "react";

import { Button, buttonVariants } from "../../components/button";
import { Checkbox } from "../../components/checkbox";
import { NumberInput, NumberInputControl, NumberInputGroup } from "../../components/number-input";
import { reconcileDataTableColumnOrder } from "./column-order";
import { useDataTable } from "./context";
import { getDataTableColumnLabel, isDataTableToolColumn, type DataTableColumn } from "./features";
import type { DataTableLabels } from "./labels";
import { columnWidthBounds } from "./pinning";

interface ColumnListOptions {
  labels: DataTableLabels;
  names: ReadonlyMap<string, string>;
  value: string[];
  onValueChange: (value: string[], details: ChangeDetails<ReorderReason>) => void;
}

const columnList = definePrimitive({
  name: "data-table-view-column-list",
  options: { labels: "value", names: "value", value: "list", onValueChange: "callback" },
  controlled: ["value"],
  state: (options: ColumnListOptions) => ({
    value: options.value,
    draft: null as ReorderDraft | null,
  }),
  sync: (options) => ({ value: options.value }),
  api: (context) => {
    const change = createChange(context);
    const reorder = createReorder(context, {
      slot: "item",
      key: "value",
      draft: "draft",
      preview: true,
      createAutoScroll: { edge: 32, speed: 10 },
      set: (value, details) => change("value", value, details),
      label: (id) => context.options().names.get(id),
      message: (details) => context.options().labels.announceColumnReorder(details),
    });

    return {
      reorder,
      move: (columnId: string, index: number) => reorder.move(columnId, index),
      columns: () => [...context.options().names].map(([value, label]) => ({ value, label })),
    };
  },
  slots: (slot) => ({
    root: slot<Record<never, never>, { order: string[] }>({
      state: (state, { api }) => ({ order: api.reorder.order(state) }),
    }),
    item: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (state, part) => ({
        "data-dragging": part.api.reorder.dragging(state, part.key) ? "" : undefined,
        "data-moving": part.api.reorder.moving(state, part.key) ? "" : undefined,
      }),
      bind: (element, part) => part.api.reorder.bind(element, part),
    }),
    handle: slot<{ value: string }>({
      props: { value: "string" },
      on: {
        keydown: (event, { api, key }) => api.reorder.keydown(event, key),
        pointerdown: (event, { api, key }) => api.reorder.pointerdown(event, key),
      },
    }),
  }),
  agent: { actions: ["move"], items: (api) => api.columns() },
});

const { Item, Handle } = createParts(columnList, { item: "li", handle: "button" });

interface DataTableViewColumnListProps<TData extends RowData> {
  columns: DataTableColumn<TData>[];
  columnsLabelId: string;
  onOrderChange: (order: string[]) => void;
  visibleDataColumnCount: number;
}

export function DataTableViewColumnList<TData extends RowData>({
  columns,
  columnsLabelId,
  onOrderChange,
  visibleDataColumnCount,
}: DataTableViewColumnListProps<TData>) {
  const { labels } = useDataTable<TData>();
  const id = useId();
  const lastColumnHintId = id + "-last-column";
  const dragHintId = id + "-reorder";
  const { columnsById, positions, movableIds, names } = useMemo(() => {
    const columnsById = new Map(columns.map((column) => [column.id, column]));
    const positions = columns.map((column) => ({
      id: column.id,
      movable: !column.getIsPinned() && !isDataTableToolColumn(column.columnDef.meta),
    }));
    const movableIds = positions.filter((column) => column.movable).map((column) => column.id);
    const names = new Map(
      movableIds.map((id) => [id, getDataTableColumnLabel(columnsById.get(id)!, labels)]),
    );
    return { columnsById, positions, movableIds, names };
  }, [columns, labels]);
  const list = usePrimitive(columnList, {
    labels,
    names,
    value: movableIds,
    onValueChange: onOrderChange,
  });

  const rows = usePart(
    list,
    "root",
    {},
    {
      "aria-labelledby": columnsLabelId,
      className: "space-y-0.5 py-0.5 ps-0.5 pe-2",
      children: ({ order }) =>
        reconcileDataTableColumnOrder(positions, order).map((columnId) => {
          const column = columnsById.get(columnId)!;
          const position = order.indexOf(columnId);
          const movable = position !== -1;
          const checked = column.getIsVisible();
          const isLastVisible =
            checked &&
            visibleDataColumnCount === 1 &&
            !isDataTableToolColumn(column.columnDef.meta);
          const checkboxId = id + "-column-" + encodeURIComponent(columnId);
          const label = getDataTableColumnLabel(column, labels);
          const visibility = (
            <>
              <Checkbox
                aria-describedby={isLastVisible ? lastColumnHintId : undefined}
                checked={checked}
                disabled={isLastVisible}
                id={checkboxId}
                onCheckedChange={(next) => {
                  column.toggleVisibility(next === true);
                }}
              />
              <label
                className={cn(
                  "min-w-0 flex-1 truncate py-1.5",
                  isLastVisible ? "cursor-not-allowed" : "cursor-pointer",
                )}
                htmlFor={checkboxId}
                title={label}
              >
                {label}
              </label>
            </>
          );
          const rowClassName =
            "flex min-h-9 items-center gap-2 rounded-md px-1 hover:bg-muted/60 focus-within:bg-muted/60";
          const width = column.getCanResize() ? (
            <NumberInput
              className="w-17 shrink-0"
              format={{ maximumFractionDigits: 2 }}
              onValueCommit={(value) => {
                if (value !== null) {
                  column.table.setColumnSizing((current) => ({ ...current, [columnId]: value }));
                }
              }}
              size="sm"
              value={column.getSize()}
              {...columnWidthBounds(column.columnDef)}
            >
              <NumberInputGroup size="sm">
                <NumberInputControl aria-label={labels.resizeColumn(label)} />
              </NumberInputGroup>
            </NumberInput>
          ) : null;

          if (!movable) {
            return (
              <li className={rowClassName} key={columnId}>
                {movableIds.length > 0 ? <span aria-hidden className="size-8 shrink-0" /> : null}
                {visibility}
                {width}
              </li>
            );
          }

          return (
            <Item
              className={cn(
                rowClassName,
                "bg-popover data-dragging:opacity-40 data-moving:bg-muted",
              )}
              key={columnId}
              value={columnId}
            >
              <Handle
                aria-describedby={dragHintId}
                aria-label={labels.dragColumn(label)}
                className={cn(
                  buttonVariants({ size: "icon-sm", variant: "ghost" }),
                  "cursor-grab touch-none text-muted-foreground active:cursor-grabbing",
                )}
                type="button"
                value={columnId}
              >
                <HugeiconsIcon aria-hidden className="size-3.5" icon={DragDropVerticalIcon} />
              </Handle>
              {visibility}
              {width}
              <div className="flex shrink-0">
                <Button
                  aria-label={labels.moveColumnUp(label)}
                  className="text-muted-foreground data-disabled:opacity-40"
                  disabled={position === 0}
                  focusableWhenDisabled
                  onClick={() => {
                    list.api.move(columnId, position - 1);
                  }}
                  size="icon-sm"
                  variant="ghost"
                >
                  <HugeiconsIcon aria-hidden className="size-3.5" icon={ArrowUp01Icon} />
                </Button>
                <Button
                  aria-label={labels.moveColumnDown(label)}
                  className="text-muted-foreground data-disabled:opacity-40"
                  disabled={position === order.length - 1}
                  focusableWhenDisabled
                  onClick={() => {
                    list.api.move(columnId, position + 1);
                  }}
                  size="icon-sm"
                  variant="ghost"
                >
                  <HugeiconsIcon aria-hidden className="size-3.5" icon={ArrowDown01Icon} />
                </Button>
              </div>
            </Item>
          );
        }),
    },
    "ul",
  );

  return (
    <>
      <p className="sr-only" id={lastColumnHintId}>
        {labels.lastVisibleColumn}
      </p>
      <p className="sr-only" id={dragHintId}>
        {labels.columnReorderHint}
      </p>
      {rows}
    </>
  );
}
