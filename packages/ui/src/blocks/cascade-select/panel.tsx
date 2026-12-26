"use client";

import { ComboboxContent } from "@tenson/ui/components/combobox";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import { mergeProps, renderElement, type RenderProp } from "@ui-sdk/react/primitive";
import { cn } from "cn";
import * as React from "react";

import { useCascadeSelectLoadState } from "./async";
import { useCascadeSelectActions, useCascadeSelectState } from "./context";
import {
  CASCADE_SELECT_LIST_HEIGHT_CLASS,
  CASCADE_SELECT_LIST_PAD_CLASS,
  CASCADE_SELECT_ROOT_KEY,
  CASCADE_SELECT_ROWS_CLASS,
  CASCADE_SELECT_SCROLL_CLASS,
  focusCascadeSelectHome,
  getCascadeSelectTabTarget,
} from "./tree";

const EMPTY_CLASS = "flex w-full justify-center py-2 text-center text-sm text-muted-foreground";

export type CascadeSelectContentProps = React.ComponentProps<typeof ComboboxContent>;

export function CascadeSelectContent({ className, anchor, ...props }: CascadeSelectContentProps) {
  const { labels, triggerElement } = useCascadeSelectActions();
  return (
    <ComboboxContent
      anchor={anchor ?? triggerElement}
      aria-label={labels.panelLabel}
      data-slot="cascade-select-content"
      className={cn(
        "flex w-auto min-w-(--anchor-width) flex-col [--cascade-select-available-height:var(--available-height)] motion-reduce:transition-none",
        className,
      )}
      {...props}
    />
  );
}

export type CascadeSelectPanelProps = React.ComponentProps<"div"> & { render?: RenderProp };

/**
 * The nav + list(s) + footer container, with no positioning of its own: inside
 * `CascadeSelectContent` for the popup case, alone for the embedded one.
 *
 * `min-h-0` and `max-h-full` are load-bearing. A flex child without `min-h-0`
 * refuses to shrink below its content, which is the usual reason a scroll area
 * never scrolls - worst embedded, where no positioner publishes
 * `--available-height`. It also owns the panel's TAB ORDER: the scroll area
 * makes itself a tab stop whenever the level overflows, stranding the footer,
 * and the panel is the only ancestor of both ends of that move in BOTH shapes.
 */
export function CascadeSelectPanel({ className, render, ...props }: CascadeSelectPanelProps) {
  const { mode } = useCascadeSelectActions();

  const handleKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || event.defaultPrevented) return;
    // A browser-level move (Ctrl+Tab switches tabs) is never ours.
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    const panel = event.currentTarget;
    const target = event.target as HTMLElement | null;
    if (!target || !panel.contains(target)) return;

    const next = getCascadeSelectTabTarget(panel, target, event.shiftKey);
    // Off either end: left to the browser, since focus is never trapped.
    if (!next) return;

    event.preventDefault();
    next.focus();
  }, []);

  const defaultProps = {
    "data-slot": "cascade-select-panel",
    "data-mode": mode,
    // In `defaultProps`, not around `props.onKeyDown`: `mergeProps` chains
    // right to left, so a consumer's handler runs FIRST and can drop this one.
    onKeyDown: handleKeyDown,
    className: cn("flex max-h-full min-h-0 w-full flex-col", className),
  };

  return renderElement("div", mergeProps(defaultProps, props), render);
}

export interface CascadeSelectListProps extends Omit<
  React.ComponentProps<typeof ComboboxPrimitive.ComboboxList>,
  "style"
> {
  style?: React.CSSProperties;
  /** Caps this level's height; the panel still shrinks to fit. Default 24rem. */
  maxHeight?: number | string;
}

/**
 * Scroll container for one level: pattern 3 of the house scroll reference,
 * viewport-bounded popup scroll. The height is `min()` of `--available-height`
 * (the positioner's space between anchor and viewport edge) and `maxHeight`,
 * so neither can be ignored; a fixed pixel cap alone still reserved 288px for
 * a panel opened 200px above the fold and spilled off screen, and wasted room
 * in a tall window. The four classes are shared with `CascadeSelectColumns` and
 * live in `cascade-select-lib.tsx`.
 */
export function CascadeSelectList({
  className,
  style,
  maxHeight: maxHeightProp,
  ...props
}: CascadeSelectListProps) {
  const { maxHeight, mode, labels, baseId, virtualized, searchScope } = useCascadeSelectActions();
  const { currentParent, deepResults } = useCascadeSelectState();
  const resolved = maxHeightProp ?? maxHeight;
  // Global hits come from the whole tree, so the parent would understate them.
  const listName =
    searchScope === "global" && deepResults
      ? labels.rootLevel
      : (currentParent?.label ?? labels.rootLevel);

  return (
    <div
      data-slot="cascade-select-list-shell"
      style={
        resolved != null
          ? ({
              ...style,
              "--cascade-select-max-height":
                typeof resolved === "number" ? `${resolved}px` : resolved,
            } as React.CSSProperties)
          : style
      }
      className={cn("relative flex max-h-full min-h-0", CASCADE_SELECT_LIST_PAD_CLASS)}
    >
      <div
        data-slot="cascade-select-list-bounds"
        className={cn(
          "flex w-full min-w-0 flex-col overscroll-contain",
          CASCADE_SELECT_LIST_HEIGHT_CLASS,
        )}
      >
        <ScrollArea className={CASCADE_SELECT_SCROLL_CLASS}>
          <ComboboxPrimitive.ComboboxList
            data-slot="cascade-select-list"

            aria-label={listName}

            id={`${baseId}-column-0`}

            {...(mode === "tree"
              ? { render: (slotProps) => <div {...slotProps} role="tree" /> }
              : null)}
            {...(virtualized ? { "data-virtualized": true } : null)}
            className={cn(
              CASCADE_SELECT_ROWS_CLASS,
              /* A windowed row is absolutely positioned, so the ROWS' box is
                 the containing block, not the scrollport: it carries the
                 padding the geometry is measured against. */
              virtualized && "relative",
              className,
            )}
            {...props}
          />
        </ScrollArea>
      </div>
    </div>
  );
}

export interface CascadeSelectEmptyProps extends Omit<
  React.ComponentProps<typeof ComboboxPrimitive.ComboboxEmpty>,
  "children"
> {
  children?: React.ReactNode;
}

/** The empty, loading and error surface, in ONE element that never unmounts.
 * `Combobox.Empty` renders whenever `filteredItems.length === 0`, as true of a
 * fetching level as of an empty one, so swapping siblings would announce "No
 * results found." over every async level. Swap the CHILDREN. */
export function CascadeSelectEmpty({ className, children, ...props }: CascadeSelectEmptyProps) {
  const { labels, retryLevel, retrySearch } = useCascadeSelectActions();
  const { query, path, searchState } = useCascadeSelectState();
  // The level whose emptiness is on screen; tree always shows the root.
  const levelKey = path.at(-1) ?? CASCADE_SELECT_ROOT_KEY;
  const loadState = useCascadeSelectLoadState(levelKey);
  const state = query.trim() ? (searchState ?? loadState) : loadState;

  let body: React.ReactNode = children ?? labels.empty;

  if (state?.error) {
    body = (
      <span data-slot="cascade-select-error" className="flex flex-col items-center gap-1.5">
        <span>{labels.error}</span>
        <button
          type="button"
          data-slot="cascade-select-retry"
          /* A real button because this lives OUTSIDE the listbox; a focusable
             element inside a `role="option"` is `nested-interactive`. */
          onClick={(event) => {
            focusCascadeSelectHome(event.currentTarget);
            // With a query set the error shown is the SEARCH's, so that is
            // what to ask again; the level behind it never failed.
            if (query.trim() && searchState?.error) retrySearch();
            else retryLevel(levelKey);
          }}
          className="rounded-md px-2 py-0.5 font-medium text-foreground outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {labels.retry}
        </button>
      </span>
    );
  } else if (state?.loading) {
    body = (
      <span data-slot="cascade-select-loading" className="flex w-full items-center justify-center">
        {labels.loading}
      </span>
    );
  }

  return (
    <ComboboxPrimitive.ComboboxEmpty
      data-slot="cascade-select-empty"
      data-state={state?.error ? "error" : state?.loading ? "loading" : "empty"}
      className={cn(EMPTY_CLASS, className)}

      render={(slotProps) => <div {...slotProps} role={undefined} aria-live={undefined} />}
      {...props}
    >
      {body}
    </ComboboxPrimitive.ComboboxEmpty>
  );
}

export type CascadeSelectStatusProps = React.ComponentProps<
  typeof ComboboxPrimitive.ComboboxStatus
>;

/**
 * Polite live region for the current level and result count, which drill-down
 * otherwise hides in a visual breadcrumb. Built on `Combobox.Status` for its
 * initial-mutation marker: Safari and VoiceOver need a text change ~200ms
 * after mount before reading a polite region at all.
 */
export function CascadeSelectStatus({ className, children, ...props }: CascadeSelectStatusProps) {
  const { announcement } = useCascadeSelectState();

  return (
    <ComboboxPrimitive.ComboboxStatus
      data-slot="cascade-select-status"
      className={cn("sr-only", className)}
      {...props}
    >
      {children ?? announcement}
    </ComboboxPrimitive.ComboboxStatus>
  );
}
