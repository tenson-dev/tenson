"use client";

import {
  ArrowRight01Icon,
  MinusSignIcon,
  RefreshIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import { mergeProps, renderElement, type RenderProp } from "@ui-sdk/react/primitive";
import { Spinner } from "@workspace/ui/components/spinner";
import { cn } from "cn";
import * as React from "react";

import { useCascadeSelectActions, useCascadeSelectRender, useCascadeSelectState } from "./context";
import {
  getCascadeSelectCount,
  getCascadeSelectMoreParent,
  getCascadeSelectPath,
  isCascadeSelectMoreNode,
} from "./tree";
import type { CascadeSelectLoadState, CascadeSelectNode } from "./types";

export type CascadeSelectRowEvent = React.MouseEvent<HTMLElement>;

const ROW_FLUSH_CLASS = "ps-1.5 pe-1.5";
const ROW_GUTTER_CLASS = "ps-1.5 pe-7";
const ROW_INDENT_CLASS = "ps-[calc(--spacing(1.5)_+_var(--cascade-select-indent,0px))]";
const INDICATOR_CLASS =
  "pointer-events-none absolute end-1.5 flex size-4 items-center justify-center";

const ROW_SHELL_CLASS = cn(
  "relative flex w-full items-center rounded-md py-1 outline-hidden select-none",
  "data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
);

const ROW_CLASS = cn(ROW_SHELL_CLASS, "cursor-default gap-2 text-sm");

export const CASCADE_SELECT_ACTION_CLASS = cn(
  ROW_SHELL_CLASS,
  ROW_FLUSH_CLASS,
  "cursor-pointer gap-2 text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50",
);

const AFFORDANCE_BOX_CLASS = "flex size-5 shrink-0 items-center justify-center rounded-sm";
const AFFORDANCE_HOVER_CLASS = "transition-colors hover:bg-background hover:text-foreground";

// Avoid expanding when the pointer just crosses a branch on the way to another column.
const CASCADE_SELECT_HOVER_EXPAND_DELAY = 150;

export interface CascadeSelectItemProps extends Omit<
  React.ComponentProps<typeof ComboboxPrimitive.ComboboxItem>,
  "value" | "children" | "className" | "style" | "onClick" | "onMouseUp"
> {
  /** No state callback: the row merges `className` and `style` itself. */
  className?: string;
  style?: React.CSSProperties;
  onClick?: (event: CascadeSelectRowEvent) => void;
  onMouseUp?: (event: CascadeSelectRowEvent) => void;
  node: CascadeSelectNode;
  /** Explicit render index. Required while virtualized and DELIBERATELY IGNORED
   *  otherwise: it self-registers the row and breaks `aria-activedescendant`. */
  index?: number;
  /** Indentation depth. Drives `--cascade-select-indent` in tree mode. */
  depth?: number;
  /** Renders the ancestor chain under the label, for deep and global search. */
  showPath?: boolean;
  /** `option` renders a real `Combobox.Item`; `button` renders identical markup
   *  outside the listbox, for the ancestor columns in columns mode. */
  as?: "option" | "button";
  /** Tree mode: this row is an expanded branch. */
  expanded?: boolean;
  /** Indent each depth by this many pixels. Tree mode only. */
  indent?: number;
  /** Whether the node has children. Defaults to the cascade-select's own answer, as do
   *  the three below: callers pass them because they already hold the level,
   *  which keeps a memoised row off the volatile context. */
  branch?: boolean;
  /** Whether the node may be committed. Defaults to the cascade-select's own answer. */
  selectable?: boolean;
  /** Whether the node is currently selected. Defaults to the cascade-select's answer. */
  selected?: boolean;
  /** Some but not all of the loaded subtree selected. `cascade` only. */
  indeterminate?: boolean;
  /** Selected nodes below this one, at any depth. Drives the trailing count. */
  selectedCount?: number;
  /** Paging row only: a request for this level is in flight. */
  loading?: boolean;
  /** Paging row only: this level's last request failed. */
  error?: boolean;
  /** Branch row only: this node's OWN children are being fetched. The chevron
   *  (or, in tree mode, the expander) becomes a spinner IN PLACE, in the same
   *  16px box: no skeleton row appears below, nothing reflows. */
  childrenLoading?: boolean;
  /** Branch row only: the last fetch of this node's children failed. The same
   *  box becomes the retry. The press path is unchanged: it goes through
   *  `navigate`, which refires the failed level rather than moving. */
  childrenError?: boolean;
  children?: React.ReactNode;
}

const CascadeSelectItem = React.memo(function CascadeSelectItem({
  node,
  index,
  depth,
  showPath = false,
  as = "option",
  expanded,
  indent = 16,
  branch: branchProp,
  selectable: selectableProp,
  selected: selectedProp,
  indeterminate: indeterminateProp,
  selectedCount: selectedCountProp,
  loading,
  error,
  childrenLoading = false,
  childrenError = false,
  className,
  children,
  onClick,
  onMouseUp,
  style,
  ...props
}: CascadeSelectItemProps) {
  // The ACTIONS context only: the state context republishes on every keystroke.
  const {
    index: treeIndex,
    mode,
    labels,
    isBranch,
    isSelectable,
    isDisabled,
    isSelected,
    isIndeterminate,
    selectedDescendantCount,
    multiple,
    branchesSelectable,
    indicator: indicatorEnabled,
    expandTrigger = "click",
    navigate,
    navigateAt,
    toggleExpanded,
    commit,
    getState,
    virtualized,
    loadMore,
    retryLevel,
  } = useCascadeSelectActions();
  // Render props come from an always-current context, or a closure goes stale.
  const { renderItem, renderLabel } = useCascadeSelectRender();

  const branch = branchProp ?? isBranch(node);
  const selectable = selectableProp ?? isSelectable(node);
  // An ancestor's flag counts: a search hit or a revealed path can list a row
  // inside a branch nobody may open. Asked here, off the near-stable context,
  // so no new prop and only a row that re-renders pays the ancestor walk.
  const disabled = isDisabled(node);
  const selected = selectedProp ?? isSelected(node);
  // A selected node is never also partially selected (a dash in a filled box).
  const indeterminate = !selected && (indeterminateProp ?? isIndeterminate(node));
  const count = branch ? getCascadeSelectCount(treeIndex, node) : 0;
  const nodeDepth = depth ?? treeIndex.depthOf.get(node.value) ?? 0;

  // O(1): the cascade-select publishes a map of selected-descendant counts, because a
  // row walking its own subtree is `rows x descendants`, paid every keystroke.
  const selectedDescendants = branch ? (selectedCountProp ?? selectedDescendantCount(node)) : 0;
  // `multiple` only: with a single selection the trigger, the breadcrumb and
  // the leaf's own check already say where it is, so swapping a branch's real
  // child total ("24") for a permanent "1" would trade a useful number away.
  const showsSelectedCount = multiple && selectedDescendants > 0;
  const trailingCount = showsSelectedCount ? selectedDescendants : count;
  // Shown selected or not: suppressing it under a checked branch read as data
  // loss, and the row's TWO trailing columns mean the count never has to share
  // a slot with the check.
  const showCount = trailingCount > 0;

  // Where a multi-select tree puts its checkbox: at the HEAD of the row, since a
  // trailing box does not follow the label stagger. Per-LIST, never per-row, or
  // the labels below an unselectable row step back out.
  const leadingCheckbox = mode === "tree" && multiple;

  // Whether this row draws a MARK, and so whether it reserves the gutter one
  // needs. `|| multiple` is the scope of the opt-out: a checkbox is the
  // selection CONTROL, so `indicator={false}` is a no-op in multi-select.
  const showsIndicator = indicatorEnabled || multiple;

  const veto = React.useCallback((event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
  }, []);

  const handleClick = React.useCallback(
    (event: CascadeSelectRowEvent) => {
      onClick?.(event);
      if (disabled) return;
      if (branch && !selectable) {
        veto(event);
        navigate(node);
      }
    },
    [onClick, node, disabled, branch, selectable, veto, navigate],
  );

  const handleMouseUp = React.useCallback(
    (event: CascadeSelectRowEvent) => {
      onMouseUp?.(event);
      if (disabled) return;
      if (branch && !selectable) veto(event);
    },
    [onMouseUp, disabled, branch, selectable, veto],
  );

  const handleExpanderClick = React.useCallback(
    (event: CascadeSelectRowEvent) => {
      event.stopPropagation();
      veto(event);
      if (expanded) {
        if (!disabled || getState().expanded.has(node.value)) {
          toggleExpanded(node.value);
        }
      } else if (!disabled) navigate(node);
    },
    [veto, node, disabled, expanded, getState, toggleExpanded, navigate],
  );

  const handleExpanderMouseUp = React.useCallback(
    (event: CascadeSelectRowEvent) => {
      event.stopPropagation();
      veto(event);
    },
    [veto],
  );

  const handleChevronClick = React.useCallback(
    (event: CascadeSelectRowEvent) => {
      event.stopPropagation();
      veto(event);
      if (disabled) return;
      // `navigate` falls through to `pushLevel`, which APPENDS: right in the
      // deepest column, but from an ancestor column it duplicated the level and
      // corrupted the path. `navigateAt` rebuilds the trail from this depth.
      if (as === "button") navigateAt(node, depth ?? 0);
      else navigate(node);
    },
    [veto, node, disabled, as, navigateAt, depth, navigate],
  );

  const handleChevronMouseUp = React.useCallback(
    (event: CascadeSelectRowEvent) => veto(event),
    [veto],
  );

  const handleButtonMouseDown = React.useCallback((event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
  }, []);

  const handleButtonClick = React.useCallback(
    (event: CascadeSelectRowEvent) => {
      onClick?.(event);
      if (disabled) return;
      if (branch && !selectable) {
        // Button rows only exist in the columns trail, where `depth` is the
        // column's own depth, so navigating replaces the trail from here.
        navigateAt(node, depth ?? 0);
        return;
      }
      if (selectable) commit(node);
    },
    [onClick, node, disabled, branch, selectable, navigateAt, depth, commit],
  );

  // The paging row's press, never a selection, whatever `selectable` says.
  const handleMoreClick = React.useCallback(
    (event: CascadeSelectRowEvent) => {
      onClick?.(event);
      veto(event);
      const parent = getCascadeSelectMoreParent(node);
      if (parent == null) return;
      if (error) retryLevel(parent);
      else if (!loading) loadMore(parent);
    },
    [onClick, veto, node, error, loading, retryLevel, loadMore],
  );

  // `expandTrigger="hover"`: resting on a BRANCH row in the ACTIVE column drills
  // in after a delay. The deepest column of columns mode only, and it never
  // commits, so a pointer crossing the panel cannot change the value.
  const hoverNavigates =
    expandTrigger === "hover" && mode === "columns" && as === "option" && branch && !disabled;
  const hoverTimerRef = React.useRef<number | null>(null);

  const cancelHoverNavigate = React.useCallback(() => {
    if (hoverTimerRef.current == null) return;
    window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
  }, []);

  const handleHoverPointerEnter = React.useCallback(() => {
    cancelHoverNavigate();
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      navigate(node);
    }, CASCADE_SELECT_HOVER_EXPAND_DELAY);
  }, [cancelHoverNavigate, navigate, node]);

  // Drilling in demotes this column to the trail WITHOUT unmounting the row, so
  // a pending timer has to die or it fires `navigate` from an inactive column.
  React.useEffect(() => {
    if (!hoverNavigates) cancelHoverNavigate();
  }, [hoverNavigates, cancelHoverNavigate]);
  React.useEffect(() => cancelHoverNavigate, [cancelHoverNavigate]);

  if (isCascadeSelectMoreNode(node)) {
    const text = error
      ? labels.error
      : loading
        ? node.count
          ? labels.loadingMore
          : labels.loading
        : labels.loadMore;

    const moreStyle =
      mode === "tree" && nodeDepth > 0
        ? ({
            ...style,
            "--cascade-select-indent": `${nodeDepth * indent}px`,
          } as React.CSSProperties)
        : style;

    const moreShared = {
      "data-slot": "cascade-select-item",
      "data-more": "",
      "data-state": error ? "error" : loading ? "loading" : "idle",
      "data-depth": nodeDepth,
      style: moreStyle,
      className: cn(
        ROW_SHELL_CLASS,
        ROW_FLUSH_CLASS,
        "justify-center gap-1.5 text-xs text-muted-foreground",
        !error && !loading && "hover:text-foreground",
        mode === "tree" && ROW_INDENT_CLASS,
        className,
      ),
    };

    const moreBody = children ?? (
      <>
        {loading ? <Spinner className="size-3.5" aria-hidden /> : null}
        <span>{text}</span>
        {/* TEXT, not a button: a focusable element inside a `role="option"`
            row is a `nested-interactive` violation. */}
        {error ? <span className="font-medium text-foreground">{labels.retry}</span> : null}
      </>
    );

    if (as === "button") {
      const buttonProps = { ...(props as React.ComponentProps<"button">) };
      delete buttonProps["aria-setsize"];
      delete buttonProps["aria-posinset"];
      delete buttonProps["aria-level"];

      return (
        <button
          type="button"
          {...moreShared}
          tabIndex={-1}
          onClick={handleMoreClick}
          {...buttonProps}
        >
          {moreBody}
        </button>
      );
    }

    return (
      <ComboboxPrimitive.ComboboxItem
        {...moreShared}
        value={node}
        {...(virtualized && index != null ? { index } : null)}
        {...(mode === "tree" ? { role: "treeitem" as const, "aria-level": nodeDepth + 1 } : null)}
        onClick={handleMoreClick}
        onMouseUp={veto}
        {...props}
      >
        {moreBody}
      </ComboboxPrimitive.ComboboxItem>
    );
  }

  const itemState = {
    branch,
    selected,
    disabled,
    depth: nodeDepth,
    count,
    path: showPath ? getCascadeSelectPath(treeIndex, node.value).slice(0, -1) : [],
  };

  const custom = renderItem?.(node, itemState);
  const customLabel = renderLabel?.(node, itemState);

  // What the markup cannot say: a branch would announce "Person 24", a naked
  // number. Trail rows are outside the listbox, so they need words for state.
  const srDetails = [
    branch ? labels.itemCount(count) : null,
    showsSelectedCount ? labels.selectedCount(selectedDescendants) : null,
    branch && mode !== "tree" ? labels.branchAffordance : null,
    as === "button" && selected ? labels.selectedState : null,
    // Option rows say this with `aria-checked="mixed"`; `role="button"` allows
    // neither that nor `aria-selected`, so a trail row says it in words.
    as === "button" && indeterminate ? labels.partiallySelectedState : null,
  ]
    .filter(Boolean)
    .map((detail) => `, ${detail}`)
    .join("");

  const checkbox = (
    <span
      data-slot="cascade-select-item-checkbox"
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-sm border border-input transition-colors",
        (selected || indeterminate) && "border-primary bg-primary text-primary-foreground",
      )}
    >
      {indeterminate ? (
        <HugeiconsIcon icon={MinusSignIcon} strokeWidth={2} className="size-3" />
      ) : selected ? (
        <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} className="size-3" />
      ) : null}
    </span>
  );

  const indicator = multiple ? checkbox : <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} />;

  const body = custom ?? children ?? (
    <>
      {/* Tree mode expands in place, so the branch marker leads the row. */}
      {mode === "tree" && branch ? (
        <span
          data-slot="cascade-select-item-expander"
          /* Pure affordance: the row itself carries `aria-expanded`. */
          aria-hidden="true"
          data-state={childrenError ? "error" : childrenLoading ? "loading" : "idle"}
          onClick={handleExpanderClick}
          onMouseUp={handleExpanderMouseUp}
          className={cn(
            "-ms-0.5",
            childrenError ? "text-destructive" : "text-muted-foreground",
            AFFORDANCE_BOX_CLASS,
            AFFORDANCE_HOVER_CLASS,
            /* A disabled row is `pointer-events-none`; only while open does its
               expander take the pointer back, to close what `expanded` opened. */
            disabled && expanded && "pointer-events-auto",
            childrenLoading && "pointer-events-none",
          )}
        >
          {childrenLoading ? (
            <Spinner aria-hidden="true" className="size-4" />
          ) : childrenError ? (
            <HugeiconsIcon icon={RefreshIcon} strokeWidth={2} className="size-4" />
          ) : (
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              strokeWidth={2}
              className={cn(
                "size-4 transition-transform",
                /* Collapsed it points INTO the level, so it mirrors; expanded
                   it points DOWN, the same in both writing modes, so the mirror
                   has to come off or `scaleX(-1)` composed with `rotate(90deg)`
                   lands it pointing up. `rtl:rotate-90` beside `rotate-90` was
                   a no-op that only looked like it handled this. */
                expanded ? "rotate-90" : "rtl:-scale-x-100",
              )}
            />
          )}
        </span>
      ) : mode === "tree" ? (
        // A LEAF's expander slot, reserved and empty: without it a leaf's label
        // started 28px off its sibling branches' and read as one level up.
        <span
          data-slot="cascade-select-item-expander-spacer"
          aria-hidden="true"
          className={cn("-ms-0.5", AFFORDANCE_BOX_CLASS)}
        />
      ) : null}

      {/* Tree + multi-select: the box leads the row, and an unselectable row
          still reserves its width. */}
      {leadingCheckbox ? (
        selectable ? (
          checkbox
        ) : (
          <span
            data-slot="cascade-select-item-checkbox-spacer"
            aria-hidden="true"
            className="size-4 shrink-0"
          />
        )
      ) : null}

      {node.icon ? (
        <span
          data-slot="cascade-select-item-icon"
          className="flex shrink-0 items-center justify-center text-muted-foreground"
        >
          {node.icon}
        </span>
      ) : null}

      {/* The row box is sized for pieces side by side; this one stacks, so it
          restates the gap: 8px reads as a paragraph break, not a subtitle. */}
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        {customLabel ?? (
          <>
            <span className="w-full truncate text-start">{node.label}</span>
            {node.description ? (
              <span
                data-slot="cascade-select-item-description"
                className="w-full truncate text-start text-xs text-muted-foreground"
              >
                {node.description}
              </span>
            ) : null}
          </>
        )}
        {showPath ? <CascadeSelectItemPath node={node} /> : null}
      </span>

      {/* The count is a bare number, and nothing else says a branch opens. */}
      {srDetails ? (
        <span data-slot="cascade-select-item-details" className="sr-only">
          {srDetails}
        </span>
      ) : null}

      {/* Tree mode expands in place, so it has no drill-in chevron. */}
      {branch && mode !== "tree" ? (
        <span
          data-slot="cascade-select-item-trailing"
          aria-hidden="true"
          className="ms-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums"
        >
          {showCount ? (
            <span
              data-slot="cascade-select-item-count"
              /* The marker a consumer (and a test) reads to tell the two
                 numbers apart without matching on a colour class. */
              {...(showsSelectedCount ? { "data-selected-count": "" } : null)}
              className={cn(showsSelectedCount && "text-primary")}
            >
              {trailingCount}
            </span>
          ) : null}
          {/* ONLY the chevron is the drill target: sharing a hit area with
              the count made a number pressable. */}
          {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The search field handles the matching keyboard expand action. */}
          <span
            data-slot="cascade-select-item-chevron"
            data-state={childrenError ? "error" : childrenLoading ? "loading" : "idle"}
            onClick={selectable ? handleChevronClick : undefined}
            onMouseUp={selectable ? handleChevronMouseUp : undefined}
            onMouseDown={as === "button" ? handleButtonMouseDown : undefined}
            className={cn(
              /* Cancels the box's outer slack, so the icon keeps its column. */
              "-me-0.5",
              AFFORDANCE_BOX_CLASS,
              selectable && AFFORDANCE_HOVER_CLASS,
              childrenError && "text-destructive",
              childrenLoading && "pointer-events-none",
            )}
          >
            {childrenLoading ? (
              <Spinner aria-hidden="true" className="size-4" />
            ) : childrenError ? (
              <HugeiconsIcon icon={RefreshIcon} strokeWidth={2} className="size-4" />
            ) : (
              <HugeiconsIcon
                icon={ArrowRight01Icon}
                strokeWidth={2}
                className="size-4 rtl:-scale-x-100"
              />
            )}
          </span>
        </span>
      ) : null}

      {branch && mode === "tree" && showCount ? (
        <span
          data-slot="cascade-select-item-count"
          {...(showsSelectedCount ? { "data-selected-count": "" } : null)}
          /* The count is spoken by the sr-only details span instead. */
          aria-hidden="true"
          className={cn(
            "ms-auto shrink-0 text-xs text-muted-foreground tabular-nums",
            showsSelectedCount && "text-primary",
          )}
        >
          {trailingCount}
        </span>
      ) : null}

      {/* No trailing indicator when a tree's box led the row, or when
          `indicator={false}` opted out. See `showsIndicator`. */}
      {selectable && !leadingCheckbox && showsIndicator ? (
        as === "button" ? (
          (multiple || selected) && (
            <span data-slot="cascade-select-item-indicator" className={INDICATOR_CLASS}>
              {indicator}
            </span>
          )
        ) : (
          <ComboboxPrimitive.ComboboxItemIndicator
            keepMounted={multiple || indeterminate}
            render={<span data-slot="cascade-select-item-indicator" className={INDICATOR_CLASS} />}
          >
            {indicator}
          </ComboboxPrimitive.ComboboxItemIndicator>
        )
      ) : null}
    </>
  );

  const rowStyle =
    mode === "tree" && nodeDepth > 0
      ? ({
          ...style,
          "--cascade-select-indent": `${nodeDepth * indent}px`,
        } as React.CSSProperties)
      : style;

  const shared = {
    "data-slot": "cascade-select-item",
    "data-branch": branch || undefined,
    "data-selected": selected || undefined,
    "data-indeterminate": indeterminate || undefined,
    "data-depth": nodeDepth,
    "data-expanded": expanded || undefined,
    // No `aria-level`: `role="option"` allows only `aria-selected`,
    // `aria-checked`, `aria-posinset` and `aria-setsize`, and a `role="button"`
    // trail row allows none of the four. Only tree mode has a role that takes a
    // level, and it adds one below.
    style: rowStyle,
    className: cn(
      ROW_CLASS,
      /*Reserve one trailing gutter across a level so branch rows align.*/
      leadingCheckbox || !showsIndicator || (branch && !branchesSelectable)
        ? ROW_FLUSH_CLASS
        : ROW_GUTTER_CLASS,
      mode === "tree" && ROW_INDENT_CLASS,
      className,
    ),
  };

  if (as === "button") {
    const buttonProps = { ...(props as React.ComponentProps<"button">) };
    // `role="button"` allows none of these, so they are dropped, not passed.
    delete buttonProps["aria-setsize"];
    delete buttonProps["aria-posinset"];
    delete buttonProps["aria-level"];

    return (
      <button
        type="button"
        {...shared}
        /* Focus stays in the search input; the trail uses ArrowLeft. */
        tabIndex={-1}
        disabled={disabled}
        aria-disabled={disabled || undefined}
        onClick={handleButtonClick}
        onMouseDown={handleButtonMouseDown}
        {...buttonProps}
      >
        {body}
      </button>
    );
  }

  return (
    <ComboboxPrimitive.ComboboxItem
      {...shared}
      value={node}
      /* THE one gate for the explicit index: supply one outside virtualized mode
         and the first arrow key leaves `aria-activedescendant` pointing at
         nothing. */
      {...(virtualized && index != null ? { index } : null)}
      disabled={disabled}
      /* Conditional spread, never `role={... : undefined}`: `mergeProps`
         iterates own keys, so `undefined` would delete `role="option"`. */
      {...(mode === "tree"
        ? {
            render: (slotProps) => <div {...slotProps} role="treeitem" />,
            "aria-level": nodeDepth + 1,
            ...(branch ? { "aria-expanded": !!expanded } : null),
          }
        : branch
          ? { "aria-haspopup": "listbox" as const }
          : null)}
      /* Only ever `mixed`: a selected row already says so with `aria-selected`,
         and two selection attributes on one row is noise. */
      {...(indeterminate ? { "aria-checked": "mixed" as const } : null)}
      {...(hoverNavigates
        ? {
            onPointerEnter: handleHoverPointerEnter,
            onPointerLeave: cancelHoverNavigate,
          }
        : null)}
      onClick={handleClick}
      onMouseUp={handleMouseUp}
      {...props}
    >
      {body}
    </ComboboxPrimitive.ComboboxItem>
  );
});

/** Ancestor chain under a deep or global hit: "Name" alone is ambiguous. */
function CascadeSelectItemPath({ node }: { node: CascadeSelectNode }) {
  const { index, labels } = useCascadeSelectActions();
  const ancestors = getCascadeSelectPath(index, node.value).slice(0, -1);
  if (!ancestors.length) return null;

  return (
    <span
      data-slot="cascade-select-item-path"
      className="flex w-full items-center gap-0.5 truncate text-start text-xs text-muted-foreground"
    >
      {ancestors.map((ancestor, i) => (
        <React.Fragment key={ancestor.value}>
          {i > 0 ? <span aria-hidden="true">{labels.pathSeparator}</span> : null}
          <span className="truncate">{ancestor.label}</span>
        </React.Fragment>
      ))}
    </span>
  );
}

/** Every load-derived prop a row needs. A PAGING row reports the level it
 *  belongs to, a BRANCH row the level it OWNS; mutually exclusive, so one call
 *  answers both. Exported because a memoised row cannot read them itself. */
export function getCascadeSelectMoreProps(
  node: CascadeSelectNode,
  loadStates: ReadonlyMap<string, CascadeSelectLoadState>,
): {
  loading: boolean;
  error: boolean;
  childrenLoading: boolean;
  childrenError: boolean;
} {
  const parent = getCascadeSelectMoreParent(node);
  if (parent == null) {
    const own = loadStates.get(node.value);
    return {
      loading: false,
      error: false,
      childrenLoading: !!own?.loading,
      childrenError: !!own?.error,
    };
  }
  const state = loadStates.get(parent);
  return {
    loading: !!state?.loading,
    error: !!state?.error,
    childrenLoading: false,
    childrenError: false,
  };
}

export interface CascadeSelectItemsProps {
  /** Replaces the default row for every item. */
  children?: (node: CascadeSelectNode, index: number) => React.ReactNode;
}

/** Whatever the active view is: the current level, the deepest column, or the
 *  flattened tree rows. Lives here so `cascade-select.tsx` never imports a row
 *  component, which would cycle with the context. `index` is deliberately not
 *  passed; see `CascadeSelectItemProps`. */
function CascadeSelectItems({ children }: CascadeSelectItemsProps) {
  const { mode, isBranch, isSelectable, isSelected, isIndeterminate } = useCascadeSelectActions();
  const { renderedItems, deepResults, treeRows, loadStates } = useCascadeSelectState();
  const showPath = deepResults !== null;

  // Answered once here, as plain booleans, so `React.memo` can skip a row.
  if (mode === "tree") {
    return (
      <>
        {treeRows.map((row, i) =>
          children ? (
            <React.Fragment key={row.node.value}>{children(row.node, i)}</React.Fragment>
          ) : (
            <CascadeSelectItem
              key={row.node.value}
              node={row.node}
              depth={row.depth}
              expanded={row.expanded}
              branch={row.branch}
              selectable={isSelectable(row.node)}
              selected={isSelected(row.node)}
              indeterminate={isIndeterminate(row.node)}
              {...getCascadeSelectMoreProps(row.node, loadStates)}
              aria-setsize={row.setSize}
              aria-posinset={row.posInSet}
            />
          ),
        )}
      </>
    );
  }

  return (
    <>
      {renderedItems.map((node, i) =>
        children ? (
          <React.Fragment key={node.value}>{children(node, i)}</React.Fragment>
        ) : (
          <CascadeSelectItem
            key={node.value}
            node={node}
            showPath={showPath}
            branch={isBranch(node)}
            selectable={isSelectable(node)}
            selected={isSelected(node)}
            indeterminate={isIndeterminate(node)}
            {...getCascadeSelectMoreProps(node, loadStates)}
            aria-setsize={renderedItems.length}
            aria-posinset={i + 1}
          />
        ),
      )}
    </>
  );
}

const CascadeSelectGroupContext = React.createContext(false);

const CASCADE_SELECT_LABEL_CLASS = cn(
  ROW_FLUSH_CLASS,
  "block truncate py-1.5 text-xs text-muted-foreground",
);

const CASCADE_SELECT_SEPARATOR_CLASS =
  "-mx-(--cascade-select-list-pad) my-1 h-px shrink-0 bg-border";

export interface CascadeSelectGroupProps extends Omit<
  React.ComponentProps<typeof ComboboxPrimitive.ComboboxGroup>,
  "className"
> {
  className?: string;
}

function CascadeSelectGroup({ className, ...props }: CascadeSelectGroupProps) {
  return (
    <CascadeSelectGroupContext.Provider value={true}>
      <ComboboxPrimitive.ComboboxGroup
        data-slot="cascade-select-group"
        className={cn("flex flex-col", className)}
        {...props}
      />
    </CascadeSelectGroupContext.Provider>
  );
}

export interface CascadeSelectLabelProps extends Omit<
  React.ComponentProps<typeof ComboboxPrimitive.ComboboxGroupLabel>,
  "className" | "style"
> {
  className?: string;
  style?: React.CSSProperties;
}

function CascadeSelectGroupLabel({ className, ...props }: CascadeSelectLabelProps) {
  return (
    <ComboboxPrimitive.ComboboxGroupLabel
      data-slot="cascade-select-label"
      className={cn(CASCADE_SELECT_LABEL_CLASS, className)}
      {...props}
    />
  );
}

// Outside a group: the same heading as a plain element. A separate component
// rather than a branch, so the hook count cannot change when a label moves in.
function CascadeSelectPlainLabel({ className, render, ...props }: CascadeSelectLabelProps) {
  const defaultProps = {
    "data-slot": "cascade-select-label",
    className: cn(CASCADE_SELECT_LABEL_CLASS, className),
  };

  return renderElement("div", mergeProps(defaultProps, props), render as RenderProp);
}

/** A heading. Inside `CascadeSelectGroup` it is the group's accessible name; outside
 *  one (the footer flyout is a menu, not a listbox) it is decoration only. */
function CascadeSelectLabel(props: CascadeSelectLabelProps) {
  const grouped = React.useContext(CascadeSelectGroupContext);
  return grouped ? <CascadeSelectGroupLabel {...props} /> : <CascadeSelectPlainLabel {...props} />;
}

export interface CascadeSelectSeparatorProps extends Omit<
  React.ComponentProps<typeof ComboboxPrimitive.ComboboxSeparator>,
  "className"
> {
  className?: string;
}

function CascadeSelectSeparator({ className, ...props }: CascadeSelectSeparatorProps) {
  return (
    <ComboboxPrimitive.ComboboxSeparator
      data-slot="cascade-select-separator"
      role="presentation"
      aria-hidden="true"
      className={cn(CASCADE_SELECT_SEPARATOR_CLASS, className)}
      {...props}
    />
  );
}

export {
  CascadeSelectGroup,
  CascadeSelectItem,
  CascadeSelectItems,
  CascadeSelectLabel,
  CascadeSelectSeparator,
};
