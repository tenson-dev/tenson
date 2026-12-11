"use client";

import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Virtualizer,
} from "@tanstack/react-virtual";
import * as React from "react";

import { CascadeSelectColumnPanel } from "./columns";
import {
  useCascadeSelectActions,
  useCascadeSelectHighlight,
  useCascadeSelectState,
} from "./context";
import type { CascadeSelectColumn } from "./context";
import { CascadeSelectItem, CascadeSelectItems, getCascadeSelectMoreProps } from "./items";

export interface UseCascadeSelectVirtualizerOptions {
  count: number;
  getScrollElement: () => HTMLElement | null;
  estimateSize?: number;
  overscan?: number;
  /** Key rows by node value, never by index: a tree expand shifts every index. */
  getItemKey: (index: number) => string | number;
  /** Render index of the highlighted row, or `-1`. Pinned into the window. */
  activeIndex?: number;
}

export type CascadeSelectVirtualizer = Virtualizer<HTMLElement, HTMLElement>;

/**
 * The cascade-select's virtualizer: TanStack plus the highlight pinning and
 * scroll-into-view a combobox list needs. `activeIndex` is clamped here, not by
 * the caller: emitted from a layout effect, it can be one commit ahead of a
 * level that just shrank and would otherwise scroll to a row that is gone.
 */
export function useCascadeSelectVirtualizer({
  count,
  getScrollElement,
  estimateSize = 32,
  overscan = 8,
  getItemKey,
  activeIndex = -1,
}: UseCascadeSelectVirtualizerOptions): CascadeSelectVirtualizer {
  const active = activeIndex >= 0 && activeIndex < count ? activeIndex : -1;

  // Keeps the highlighted row mounted so `aria-activedescendant` never dangles.
  const rangeExtractor = React.useCallback(
    (range: Range) => {
      const indices = new Set(defaultRangeExtractor(range));
      if (active !== -1) indices.add(active);
      return Array.from(indices).sort((a, b) => a - b);
    },
    [active],
  );

  const measureEstimate = React.useCallback(() => estimateSize, [estimateSize]);

  // React Compiler bails on `useVirtualizer` HERE, and only here - the bail does not
  // propagate to the components that call this hook. They opt out themselves.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count,
    getScrollElement,
    estimateSize: measureEstimate,
    overscan,
    getItemKey,
    rangeExtractor,
  });

  React.useEffect(() => {
    if (active === -1) return;
    virtualizer.scrollToIndex(active, { align: "auto" });
  }, [active, count, virtualizer]);

  return virtualizer;
}

interface CascadeSelectVirtualGutter {
  block: number;
  inline: number;
}

const NO_GUTTER: CascadeSelectVirtualGutter = { block: 0, inline: 0 };

/**
 * The ROWS' BOX's own padding, never the scrollport's (separate element, reads
 * a flat zero). Measured because every style sets its own: a windowed row is
 * positioned against this box's PADDING box while the scroll-height spacer is
 * an in-flow child of its CONTENT box, so without it rows sit flush.
 */
function useCascadeSelectVirtualGutter(
  contentElement: HTMLElement | null,
): CascadeSelectVirtualGutter {
  const [gutter, setGutter] = React.useState<CascadeSelectVirtualGutter>(NO_GUTTER);

  React.useLayoutEffect(() => {
    if (!contentElement) return;
    const styles = getComputedStyle(contentElement);
    const block = Number.parseFloat(styles.paddingTop) || 0;
    const inline = Number.parseFloat(styles.paddingInlineStart || styles.paddingLeft) || 0;
    // oxlint-disable-next-line react/set-state-in-effect -- The virtual item offsets require the mounted scrollport's measured padding.
    setGutter((previous) =>
      previous.block === block && previous.inline === inline ? previous : { block, inline },
    );
  }, [contentElement]);

  return gutter;
}

/** Logical insets, not `left` / `width`, so RTL needs no second code path. */
function cascadeSelectVirtualRowStyle(
  start: number,
  gutter: CascadeSelectVirtualGutter,
): React.CSSProperties {
  return {
    position: "absolute",
    top: 0,
    insetInlineStart: gutter.inline,
    insetInlineEnd: gutter.inline,
    transform: `translateY(${start + gutter.block}px)`,
  };
}

/**
 * The element that actually SCROLLS: the `ScrollArea` viewport above the rows'
 * box, not the rows' box itself, which never overflows, so a virtualizer aimed
 * at it would read a full `clientHeight` and render every row. `closest` rather
 * than `parentElement`, plus a fallback to the content element, keeps a
 * hand-written `overflow-y-auto` container working.
 */
function cascadeSelectScrollElement(content: HTMLElement | null): HTMLElement | null {
  if (!content) return null;
  return content.closest<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? content;
}

/**
 * `role="presentation"` keeps the listbox owning nothing but options, and this
 * node's parent IS the rows' box, saving a ref threaded through `CascadeSelectList`.
 */
function CascadeSelectVirtualSpacer({
  height,
  onContentElement,
}: {
  height: number;
  onContentElement: (element: HTMLElement | null) => void;
}) {
  return (
    <div
      ref={(node) => onContentElement(node?.parentElement ?? null)}
      role="presentation"
      data-slot="cascade-select-virtual-spacer"
      style={{ height }}
    />
  );
}

export interface CascadeSelectVirtualItemsProps {
  /** Row height before measurement. Defaults to the root `estimateRowSize`. */
  estimateSize?: number;
  /** Rows rendered beyond each edge. Defaults to the root `overscan`. */
  overscan?: number;
}

function CascadeSelectVirtualItems(props: CascadeSelectVirtualItemsProps) {
  const { virtualized, registerVirtualRenderer } = useCascadeSelectActions();

  React.useLayoutEffect(() => registerVirtualRenderer(), [registerVirtualRenderer]);

  if (!virtualized) return <CascadeSelectItems />;

  return <CascadeSelectVirtualRows {...props} />;
}

function CascadeSelectVirtualRows({ estimateSize, overscan }: CascadeSelectVirtualItemsProps) {
  /* The `useCascadeSelectVirtualizer` bail does NOT reach here: the compiler caches
     `getVirtualItems()` on the virtualizer, whose identity never changes, so the
     window freezes on scroll. Inert where no compiler runs. */
  "use no memo";

  const {
    estimateRowSize,
    overscan: rootOverscan,
    mode,
    isBranch,
    isSelectable,
    isSelected,
    isIndeterminate,
  } = useCascadeSelectActions();
  const { renderedItems, treeRows, deepResults, loadStates } = useCascadeSelectState();
  // Re-renders on every highlight change, and has to: the pinned row and the
  // scroll target are both derived from it.
  const highlight = useCascadeSelectHighlight();

  const [contentElement, setContentElement] = React.useState<HTMLElement | null>(null);
  const gutter = useCascadeSelectVirtualGutter(contentElement);

  const tree = mode === "tree";
  const count = tree ? treeRows.length : renderedItems.length;
  const showPath = !tree && deepResults !== null;

  const getItemKey = React.useCallback(
    (index: number) => (tree ? treeRows[index]?.node.value : renderedItems[index]?.value) ?? index,
    [tree, treeRows, renderedItems],
  );

  const virtualizer = useCascadeSelectVirtualizer({
    count,
    getScrollElement: () => cascadeSelectScrollElement(contentElement),
    estimateSize: estimateSize ?? estimateRowSize,
    overscan: overscan ?? rootOverscan,
    getItemKey,
    activeIndex: highlight.index,
  });

  return (
    <>
      <CascadeSelectVirtualSpacer
        height={virtualizer.getTotalSize()}
        onContentElement={setContentElement}
      />
      {virtualizer.getVirtualItems().map((row) => {
        const flat = tree ? treeRows[row.index] : undefined;
        const node = tree ? flat?.node : renderedItems[row.index];
        // For one commit after a query narrows the level, the window can name
        // a row it no longer has; the count recomputes on the same tick.
        if (!node) return null;

        return (
          <CascadeSelectItem
            key={row.key}
            /* Measured, not estimated: rows are two lines with a `description`
               and three in deep or global search, and row height is per
               style. An estimate alone would make `scrollToIndex` land on the
               wrong row. */
            ref={virtualizer.measureElement}
            data-index={row.index}
            style={cascadeSelectVirtualRowStyle(row.start, gutter)}
            node={node}
            index={row.index}
            depth={flat?.depth}
            expanded={flat?.expanded}
            branch={flat ? flat.branch : isBranch(node)}
            selectable={isSelectable(node)}
            selected={isSelected(node)}
            indeterminate={isIndeterminate(node)}
            {...getCascadeSelectMoreProps(node, loadStates)}
            showPath={showPath}
            aria-setsize={flat ? flat.setSize : count}
            aria-posinset={flat ? flat.posInSet : row.index + 1}
          />
        );
      })}
    </>
  );
}

export interface CascadeSelectVirtualColumnProps extends CascadeSelectVirtualItemsProps {
  column: CascadeSelectColumn;
}

function CascadeSelectVirtualColumn({
  column,
  estimateSize,
  overscan,
}: CascadeSelectVirtualColumnProps) {
  const { virtualized, registerVirtualRenderer, virtualize, virtualizeThreshold } =
    useCascadeSelectActions();

  React.useLayoutEffect(() => registerVirtualRenderer(), [registerVirtualRenderer]);

  const windowed = column.active
    ? virtualized
    : (virtualize ?? column.items.length >= virtualizeThreshold);

  if (!windowed) return <CascadeSelectColumnPanel column={column} />;

  return (
    <CascadeSelectColumnPanel column={column} virtualized>
      {column.active ? (
        <CascadeSelectVirtualActiveColumnRows
          column={column}
          estimateSize={estimateSize}
          overscan={overscan}
        />
      ) : (
        <CascadeSelectVirtualColumnRows
          column={column}
          estimateSize={estimateSize}
          overscan={overscan}
          activeIndex={-1}
        />
      )}
    </CascadeSelectColumnPanel>
  );
}

/** Only the active column subscribes to the highlight; a trail column must not. */
function CascadeSelectVirtualActiveColumnRows(props: CascadeSelectVirtualColumnProps) {
  const highlight = useCascadeSelectHighlight();
  return <CascadeSelectVirtualColumnRows {...props} activeIndex={highlight.index} />;
}

function CascadeSelectVirtualColumnRows({
  column,
  estimateSize,
  overscan,
  activeIndex,
}: CascadeSelectVirtualColumnProps & { activeIndex: number }) {
  /* The `useCascadeSelectVirtualizer` bail does NOT reach here: the compiler caches
     `getVirtualItems()` on the virtualizer, whose identity never changes, so the
     window freezes on scroll. Inert where no compiler runs. */
  "use no memo";

  const {
    estimateRowSize,
    overscan: rootOverscan,
    baseId,
    isBranch,
    isSelectable,
    isSelected,
    isIndeterminate,
  } = useCascadeSelectActions();
  const { loadStates } = useCascadeSelectState();

  const [contentElement, setContentElement] = React.useState<HTMLElement | null>(null);
  const gutter = useCascadeSelectVirtualGutter(contentElement);

  const items = column.items;
  const getItemKey = React.useCallback((index: number) => items[index]?.value ?? index, [items]);

  const virtualizer = useCascadeSelectVirtualizer({
    count: items.length,
    getScrollElement: () => cascadeSelectScrollElement(contentElement),
    estimateSize: estimateSize ?? estimateRowSize,
    overscan: overscan ?? rootOverscan,
    getItemKey,
    activeIndex,
  });

  return (
    <>
      <CascadeSelectVirtualSpacer
        height={virtualizer.getTotalSize()}
        onContentElement={setContentElement}
      />
      {virtualizer.getVirtualItems().map((row) => {
        const node = items[row.index];
        if (!node) return null;
        const open = node.value === column.activeValue;

        return (
          <CascadeSelectItem
            key={row.key}
            ref={virtualizer.measureElement}
            data-index={row.index}
            style={cascadeSelectVirtualRowStyle(row.start, gutter)}
            node={node}
            as={column.active ? "option" : "button"}
            depth={column.depth}
            branch={isBranch(node)}
            selectable={isSelectable(node)}
            selected={isSelected(node)}
            indeterminate={isIndeterminate(node)}
            {...getCascadeSelectMoreProps(node, loadStates)}
            data-open={open || undefined}
            className={open ? "bg-accent/60 text-accent-foreground" : undefined}
            /* Only the listbox column may carry an index or listbox metadata.
               A trail row is a `role="button"`, which allows neither. */
            {...(column.active
              ? {
                  index: row.index,
                  "aria-setsize": items.length,
                  "aria-posinset": row.index + 1,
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
      })}
    </>
  );
}

export { CascadeSelectVirtualColumn, CascadeSelectVirtualItems };
