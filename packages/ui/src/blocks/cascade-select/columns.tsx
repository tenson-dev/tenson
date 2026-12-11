"use client";

import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { Spinner } from "@workspace/ui/components/spinner";
import { cn } from "cn";
import * as React from "react";

import { useCascadeSelectActions, useCascadeSelectState } from "./context";
import type { CascadeSelectColumn } from "./context";
import { CascadeSelectItem, getCascadeSelectMoreProps } from "./items";
import {
  CASCADE_SELECT_LIST_HEIGHT_CLASS,
  CASCADE_SELECT_LIST_PAD_CLASS,
  CASCADE_SELECT_ROOT_KEY,
  cascadeSelectDevelopment,
  CASCADE_SELECT_ROWS_CLASS,
  CASCADE_SELECT_SCROLL_CLASS,
  focusCascadeSelectHome,
  warnCascadeSelectOnce,
} from "./tree";

export interface CascadeSelectColumnsProps extends Omit<
  React.ComponentProps<"fieldset">,
  "children"
> {
  /** Width of each column. */
  columnWidth?: number | string;
  /** Height CAP per column. Falls back to the root `maxHeight`, then 24rem. */
  maxHeight?: number | string;
  /** Replaces the default panel; the seam a windowed column plugs into. */
  children?: (column: CascadeSelectColumn) => React.ReactNode;
}

function CascadeSelectColumns({
  className,
  columnWidth = 220,
  maxHeight: maxHeightProp,
  children,
  ...props
}: CascadeSelectColumnsProps) {
  const { maxHeight, mode, labels } = useCascadeSelectActions();
  const { columns } = useCascadeSelectState();

  // Before the early return, so the hook count is the same in both modes.
  React.useEffect(() => {
    if (!cascadeSelectDevelopment) return;
    if (mode === "columns") return;
    warnCascadeSelectOnce(
      `columns-outside-columns-mode:${mode}`,
      `\`CascadeSelectColumns\` renders nothing in \`mode="${mode}"\`, so \`columnWidth\` and everything else on it does nothing. Set \`mode="columns"\` on the root, or render \`CascadeSelectList\` instead.`,
    );
  }, [mode]);

  if (mode !== "columns") return null;

  const height = maxHeightProp ?? maxHeight;
  const toCss = (value: number | string) => (typeof value === "number" ? `${value}px` : value);

  return (
    <fieldset
      data-slot="cascade-select-columns"
      aria-label={labels.columnsLabel}
      style={
        {
          "--cascade-select-column-width": toCss(columnWidth),
          /* Set only from an EXPLICIT cap: unset means "24rem or what the
             viewport leaves", via the `min()` fallback on the panel. A `?? 280`
             default here ignored short viewports and wasted tall ones. */
          ...(height != null ? { "--cascade-select-max-height": toCss(height) } : null),
        } as React.CSSProperties
      }
      className={cn(
        /* `max-h-full` with `min-h-0`: the trail is the panel's shrinking
           child, and the columns inside it size against this box. */
        "flex max-h-full min-h-0 min-w-0 items-stretch overflow-x-auto overscroll-x-contain",
        CASCADE_SELECT_LIST_PAD_CLASS,
        className,
      )}
      {...props}
    >
      {columns.map((column) =>
        children ? (
          <React.Fragment key={column.depth}>{children(column)}</React.Fragment>
        ) : (
          <CascadeSelectColumnPanel key={column.depth} column={column} />
        ),
      )}
    </fieldset>
  );
}

// Box sizing keeps the row widths equal when a later column has a divider.
const PANEL_CLASS = cn(
  "box-content flex w-(--cascade-select-column-width) shrink-0 flex-col not-first:border-s not-first:border-border/60",
  CASCADE_SELECT_LIST_HEIGHT_CLASS,
);

export interface CascadeSelectColumnPanelProps {
  column: CascadeSelectColumn;
  /** Replaces the panel's rows; the empty state still wins on an empty column. */
  children?: React.ReactNode;
  /** Containing block for the windowed column's absolutely positioned rows. */
  virtualized?: boolean;
}

function CascadeSelectColumnPanel({
  column,
  children,
  virtualized,
}: CascadeSelectColumnPanelProps) {
  const {
    labels,
    baseId,
    isBranch,
    isSelectable,
    isSelected,
    isIndeterminate,
    retryLevel,
    searchScope,
  } = useCascadeSelectActions();
  const { loadStates, deepResults } = useCascadeSelectState();

  // Keyed per level, not one global flag: columns load and land independently.
  const columnKey = column.parent?.value ?? CASCADE_SELECT_ROOT_KEY;
  const loadState = loadStates.get(columnKey);

  let emptyBody: React.ReactNode = labels.empty;
  if (loadState?.error) {
    emptyBody = (
      <>
        {labels.error}{" "}
        <button
          type="button"
          data-slot="cascade-select-retry"
          onClick={(event) => {
            // Same hand-off as the panel's Retry: a trail column, or an
            // inline one, can hold focus, and the loading state unmounts this.
            focusCascadeSelectHome(event.currentTarget);
            retryLevel(columnKey);
          }}
          className="rounded-md px-1 font-medium text-foreground outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {labels.retry}
        </button>
      </>
    );
  } else if (loadState?.loading) {
    emptyBody = (
      <span className="flex items-center gap-1.5">
        <Spinner className="size-3.5" aria-hidden />
        {labels.loading}
      </span>
    );
  }

  const rows =
    column.items.length === 0 ? (
      <p
        data-slot="cascade-select-column-empty"
        data-state={loadState?.error ? "error" : loadState?.loading ? "loading" : "empty"}
        className="px-2 py-1.5 text-sm text-muted-foreground"
      >
        {emptyBody}
      </p>
    ) : (
      (children ??
      column.items.map((node, i) => {
        const open = node.value === column.activeValue;
        return (
          <CascadeSelectItem
            key={node.value}
            node={node}
            /* A trail row must not compete for `aria-activedescendant`. */
            as={column.active ? "option" : "button"}
            depth={column.depth}
            /* Answered here, not in the row: the trail rows are memoised too. */
            branch={isBranch(node)}
            selectable={isSelectable(node)}
            selected={isSelected(node)}
            indeterminate={isIndeterminate(node)}
            {...getCascadeSelectMoreProps(node, loadStates)}
            data-open={open || undefined}
            className={open ? "bg-accent/60 text-accent-foreground" : undefined}
            /* Set metadata is option-only; a trail row is a `role="button"`. */
            {...(column.active
              ? {
                  "aria-setsize": column.items.length,
                  "aria-posinset": i + 1,
                }
              : null)}
            {...(!column.active && open
              ? {
                  "aria-expanded": true,
                  "aria-controls": `${baseId}-column-${column.depth + 1}`,
                }
              : null)}
          />
        );
      }))
    );

  const shared = {
    "data-slot": "cascade-select-column",
    "data-active": column.active || undefined,
    "data-depth": column.depth,
    // Addressable so the opening trail row can point `aria-controls` here, and
    // named even at the root, which has no parent label to borrow.
    id: `${baseId}-column-${column.depth}`,
    // Global hits come from the whole tree, so the parent would understate them.
    "aria-label":
      column.active && searchScope === "global" && deepResults
        ? labels.rootLevel
        : (column.parent?.label ?? labels.rootLevel),

    ...(virtualized ? { "data-virtualized": true } : null),
  };

  // A windowed row is absolutely positioned, so the ROWS' box is the containing
  // block, not the scrollport: it carries the padding the geometry is measured
  // against.
  const rowsClass = cn(CASCADE_SELECT_ROWS_CLASS, virtualized && "relative");

  // The active column owns the input's keyboard navigation and active descendant.
  const body = column.active ? (
    <ComboboxPrimitive.ComboboxList {...shared} className={rowsClass}>
      {rows}
    </ComboboxPrimitive.ComboboxList>
  ) : (
    // A named `group`, not a second listbox competing with the active column.
    <fieldset {...shared} className={cn("min-w-0", rowsClass)}>
      {rows}
    </fieldset>
  );

  return (
    <div
      data-slot="cascade-select-column-bounds"
      /* Repeated from `shared`: this box, not the semantic element, owns the
         width, the divider and the height, so style hooks must reach it, and
         `:first-child` on the semantic element no longer means "first column"
         (it is its own scrollport's only child). */
      data-active={column.active || undefined}
      data-depth={column.depth}
      className={PANEL_CLASS}
    >
      <ScrollArea className={CASCADE_SELECT_SCROLL_CLASS}>{body}</ScrollArea>
    </div>
  );
}

export { CascadeSelectColumnPanel, CascadeSelectColumns };
