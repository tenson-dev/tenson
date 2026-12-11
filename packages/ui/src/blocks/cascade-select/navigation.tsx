"use client";

import { ArrowLeft01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { isRTL } from "@ui-sdk/core";
import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import { mergeProps, renderElement, type RenderProp } from "@ui-sdk/react/primitive";
import { cn } from "cn";
import * as React from "react";

import { useCascadeSelectActions, useCascadeSelectState } from "./context";
import { resolveCascadeSelectSearchLabel } from "./labels";
import {
  collapseCascadeSelectPath,
  getCascadeSelectFooterStops,
  getCascadeSelectPath,
} from "./tree";
import type { CascadeSelectCollapse, CascadeSelectNode, CascadeSelectValueDisplay } from "./types";

function PathChevron() {
  return (
    <HugeiconsIcon
      icon={ArrowRight01Icon}
      strokeWidth={2}
      className="size-3 shrink-0 opacity-50 rtl:-scale-x-100"
    />
  );
}

export type CascadeSelectNavProps = React.ComponentProps<"div"> & { render?: RenderProp };

/**
 * Header: back control, search input, and the separator under them. The
 * breadcrumb belongs with the list below: it describes the rows, not the field.
 */
function CascadeSelectNav({ className, render, ...props }: CascadeSelectNavProps) {
  const defaultProps = {
    "data-slot": "cascade-select-nav",
    className: cn(
      // `py-1`, not `py-1.5`: the row inside sets its own per-style height, so
      // even padding read too tall. 6px beside the field, 4px above and below.
      "flex shrink-0 flex-col gap-1 border-b border-border/60 px-1.5 py-1",
      className,
    ),
  };

  return renderElement("div", mergeProps(defaultProps, props), render);
}

export interface CascadeSelectBackProps extends Omit<
  React.ComponentProps<"button"> & { render?: RenderProp },
  "children"
> {
  children?: React.ReactNode;
}

/** Pops one level. Renders nothing at the root, so no dead header space. */
function CascadeSelectBack({ className, children, render, ...props }: CascadeSelectBackProps) {
  const { popLevel, labels, mode } = useCascadeSelectActions();
  const { path } = useCascadeSelectState();

  const hidden = mode !== "drill" || path.length === 0;

  const defaultProps = {
    "data-slot": "cascade-select-back",
    type: "button" as const,
    "aria-label": labels.back,
    onClick: () => popLevel(),
    className: cn(
      "flex shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
      // A notch under the row height: an affordance, not a second field.
      "size-6",
      className,
    ),
    children: children ?? (
      <HugeiconsIcon icon={ArrowLeft01Icon} strokeWidth={2} className="size-4 rtl:-scale-x-100" />
    ),
  };

  const element = renderElement("button", mergeProps(defaultProps, props), render);

  return hidden ? null : element;
}

export interface CascadeSelectBreadcrumbProps extends Omit<
  React.ComponentProps<"nav"> & { render?: RenderProp },
  "children"
> {
  /** Maximum visible node segments before the middle collapses. */
  maxSegments?: number;
  collapse?: CascadeSelectCollapse;
  /** Clicking a segment navigates back to that level. Defaults to true. */
  interactive?: boolean;
}

/**
 * Compact trail of the current level AND its ancestors, collapsed by the same
 * helper as `CascadeSelectValue` so panel and trigger cannot disagree. The current
 * level IS the last crumb: dropping it read as a rendering bug, a trail naming
 * only the places you are not.
 */
function CascadeSelectBreadcrumb({
  className,
  maxSegments = 3,
  collapse = "middle",
  interactive = true,
  render,
  ...props
}: CascadeSelectBreadcrumbProps) {
  const { goToDepth, mode, labels } = useCascadeSelectActions();
  const { path, index } = useCascadeSelectState();

  // The WHOLE path, current level included; unresolvable entries drop out.
  const nodes = path
    .map((value) => index.byValue.get(value))
    .filter(Boolean) as CascadeSelectNode[];
  const segments = collapseCascadeSelectPath(nodes, { maxSegments, collapse });
  // `collapseCascadeSelectPath` never collapses the last node away, so this is
  // always the final segment - derived rather than assumed, so a `collapse`
  // mode that ever changes that cannot mark an ancestor as the current page.
  const currentValue = nodes.at(-1)?.value ?? null;

  const hidden = mode !== "drill" || nodes.length === 0;

  const goTo = (node: CascadeSelectNode) => {
    const depth = path.indexOf(node.value);
    if (depth < 0) return;
    // `goToDepth`, not a bare `setPath`: it reports `reason: "breadcrumb"`,
    // clears the query and drops any pending navigation.
    goToDepth(depth + 1);
  };

  const defaultProps = {
    "data-slot": "cascade-select-breadcrumb",
    "aria-label": labels.breadcrumbLabel,
    className: cn(
      "flex min-w-0 shrink-0 items-center gap-0.5 pt-1.5 pb-0.5 text-xs text-muted-foreground",
      // Lines up with the ROWS, not the header: each style's list padding plus
      // its row inset. vega/mira/rhea `p-1`+`pl-2`, nova `p-1`+`pl-1.5`, maia
      // `p-1`+`pl-3`, lyra `pl-2`, luma/sera `p-1.5`+`pl-3`, per style-*.css.
      "px-2.5",
      className,
    ),
    children: segments.map((segment, i) => (
      <React.Fragment key={segment.type === "node" ? segment.node?.value : `gap-${i}`}>
        {i > 0 ? <PathChevron /> : null}
        {segment.type === "ellipsis" ? (
          <span
            data-slot="cascade-select-breadcrumb-ellipsis"
            title={segment.hidden.map((n) => n.label).join(` ${labels.pathSeparator} `)}
            className="shrink-0"
          >
            &hellip;
          </span>
        ) : interactive && segment.node.value !== currentValue ? (
          <button
            type="button"
            data-slot="cascade-select-breadcrumb-item"
            onClick={() => goTo(segment.node)}
            className="max-w-32 truncate rounded-sm outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {segment.node.label}
          </button>
        ) : (
          <span
            data-slot="cascade-select-breadcrumb-item"
            /* The level on screen: a span because it goes nowhere, plus
               `aria-current="page"` so it is not read as one of a flat list. */
            {...(segment.node.value === currentValue ? { "aria-current": "page" as const } : null)}
            className={cn(
              "max-w-32 truncate",
              segment.node.value === currentValue && "font-medium text-foreground",
            )}
          >
            {segment.node.label}
          </span>
        )}
      </React.Fragment>
    )),
  };

  const element = renderElement("nav", mergeProps(defaultProps, props), render);

  return hidden ? null : element;
}

export type CascadeSelectInputProps = React.ComponentProps<
  typeof ComboboxPrimitive.ComboboxInput
> & {
  /** Renders the back control inline, before the field. Defaults to true. */
  showBack?: boolean;
};

type CascadeSelectInputKeyEvent = Parameters<
  NonNullable<React.ComponentProps<typeof ComboboxPrimitive.ComboboxInput>["onKeyDown"]>
>[0];

function CascadeSelectInput({
  className,
  showBack = true,
  placeholder,
  onKeyDown,
  "aria-describedby": ariaDescribedBy,
  ...props
}: CascadeSelectInputProps) {
  const {
    labels,
    popLevel,
    mode,
    getHighlighted,
    isBranch,
    isDisabled,
    navigate,
    index,
    toggleExpanded,
    inline,
    invalid,
    baseId,
    searchScope,
    highlightItem,
    inputRef,
  } = useCascadeSelectActions();
  const { currentParent, query, path, expanded, renderedItems, treeRows } = useCascadeSelectState();

  // Root wording under a global search: naming the level on screen would
  // promise a narrower search than the one that runs.
  const resolvedPlaceholder =
    placeholder ??
    resolveCascadeSelectSearchLabel(
      labels,
      searchScope === "global" ? undefined : currentParent?.label,
    );

  // Not `showBack`: `CascadeSelectBack` renders nothing at the root or outside
  // drill mode, where the field's own leading `px-1.5` is wanted. Beside the
  // button it stacks with the row's `gap-1` into a 10px hole, hence `ps-0`.
  const backVisible = showBack && mode === "drill" && path.length > 0;

  const hintId = `${baseId}-hint`;

  const listId = `${baseId}-column-${mode === "columns" ? path.length : 0}`;

  const hintRef = React.useRef<HTMLSpanElement>(null);
  const [hintDir, setHintDir] = React.useState<"ltr" | "rtl">("ltr");
  React.useLayoutEffect(() => {
    const hint = hintRef.current;
    if (!hint) return;
    setHintDir(isRTL(hint) ? "rtl" : "ltr");
  }, []);

  const handleTreeKeyDown = (
    event: CascadeSelectInputKeyEvent,
    caretAtStart: boolean,
    caretAtEnd: boolean,
    forwardKey: "ArrowLeft" | "ArrowRight",
    backKey: "ArrowLeft" | "ArrowRight",
  ) => {
    const forward = event.key === forwardKey;
    if (!forward && event.key !== backKey) return;
    if (forward ? !caretAtEnd : !caretAtStart) return;

    const highlighted = getHighlighted();
    if (!highlighted) return;
    const rowIndex = treeRows.findIndex((row) => row.node.value === highlighted.value);
    const row = treeRows[rowIndex];
    if (!row) return;

    if (forward) {
      if (!row.branch) return;
      event.preventDefault();
      if (!row.expanded) {
        // `navigate`, not `toggleExpanded`: it waits for an unloaded branch's
        // children, so the keyboard path in matches the expander.
        navigate(row.node);
        return;
      }
      // `flattenCascadeSelectTree` emits children right after their parent, so the
      // first child is the next row. The depth check covers an empty branch.
      const child = treeRows[rowIndex + 1];
      if (child && child.depth === row.depth + 1) {
        highlightItem(child.node);
      }
      return;
    }

    // A query holds every hit's ancestors open without adding them to
    // `expanded`, so the toggle would ADD such a row: it would open a disabled
    // one for good. That row moves to its parent instead, as a closed one does.
    const heldByQuery = isDisabled(row.node) && !expanded.has(row.node.value);
    if (row.branch && row.expanded && !heldByQuery) {
      event.preventDefault();
      toggleExpanded(row.node.value);
      return;
    }

    const parentValue = index.parentOf.get(row.node.value);
    if (!parentValue) return;
    const parent = treeRows.find((entry) => entry.node.value === parentValue);
    if (!parent) return;
    event.preventDefault();
    highlightItem(parent.node);
  };

  const handleKeyDown = (event: CascadeSelectInputKeyEvent) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;

    const field = event.currentTarget;
    const caretAtStart = field.selectionStart === 0 && field.selectionEnd === 0;
    const caretAtEnd = field.selectionStart === query.length && field.selectionEnd === query.length;

    // ArrowDown at the END of the list hands real focus to the pinned footer,
    // the key a combobox is actually navigated with; Tab still works and still
    // skips the scroll area. An EMPTY list hands off at once, and the footer
    // owns the way back. Counted from state, so a windowed list still answers.
    if (event.key === "ArrowDown" && !event.altKey) {
      const rowCount = mode === "tree" ? treeRows.length : renderedItems.length;
      const lastValue =
        mode === "tree" ? treeRows[rowCount - 1]?.node.value : renderedItems[rowCount - 1]?.value;
      const highlighted = getHighlighted();
      const atEnd = rowCount === 0 || (highlighted != null && highlighted.value === lastValue);
      if (atEnd) {
        const panel = field.closest<HTMLElement>('[data-slot="cascade-select-panel"]');
        const stop = panel ? getCascadeSelectFooterStops(panel)[0] : undefined;
        if (stop) {
          event.preventDefault();

          highlightItem(null);
          stop.focus();
          return;
        }
      }
    }

    // The level keys are LOGICAL, not physical: in RTL, ArrowLeft opens a
    // branch and ArrowRight goes back. They act only at the caret edge, and
    // those guards do NOT mirror: `selectionStart === 0` is the logical start.
    const rtl = isRTL(field);
    const forwardKey = rtl ? "ArrowLeft" : "ArrowRight";
    const backKey = rtl ? "ArrowRight" : "ArrowLeft";

    if (mode === "tree") {
      handleTreeKeyDown(event, caretAtStart, caretAtEnd, forwardKey, backKey);
      return;
    }

    if (event.key === forwardKey && caretAtEnd) {
      const highlighted = getHighlighted();
      if (highlighted && isBranch(highlighted)) {
        event.preventDefault();
        navigate(highlighted);
        return;
      }
    }

    // Backspace on an empty query pops a level too, so the keyboard way out of
    // a level is symmetric with typing into it.
    if (
      (event.key === backKey && caretAtStart) ||
      (event.key === "Backspace" && query.length === 0)
    ) {
      if (path.length > 0) {
        event.preventDefault();
        popLevel();
      }
    }
  };

  return (
    <div
      data-slot="cascade-select-input-row"
      className={cn(
        "flex shrink-0 items-center gap-1",

        "h-8",
      )}
    >
      {showBack ? <CascadeSelectBack /> : null}
      <ComboboxPrimitive.ComboboxInput
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- The search field mounts in the popup opened by the user.
        autoFocus={!inline}
        ref={inputRef}
        aria-label={resolvedPlaceholder}
        data-slot="cascade-select-input"
        placeholder={resolvedPlaceholder}
        onKeyDown={handleKeyDown}
        /* Nothing on screen says the level keys exist. */
        aria-describedby={[ariaDescribedBy, hintId].filter(Boolean).join(" ")}

        {...(mode === "tree" ? { "aria-haspopup": "tree" as const } : null)}

        {...(inline ? { "aria-expanded": true, "aria-controls": listId } : null)}
        /* No trigger to carry the invalid state in the `inline` case. */
        {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : null)}
        className={cn(
          "h-full w-full min-w-0 flex-1 bg-transparent px-1.5 text-sm outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
          backVisible && "ps-0",
          className,
        )}
        {...props}
      />
      <span id={hintId} ref={hintRef} className="sr-only">
        {/* `hintDir`, not `direction`: the context alone misses an RTL app that
            uses a `dir` attribute instead of `DirectionProvider`. */}
        {labels.keyboardHint(mode, hintDir)}
      </span>
    </div>
  );
}

export interface CascadeSelectValueProps extends Omit<
  React.ComponentProps<"span"> & { render?: RenderProp },
  "children"
> {
  /** `path` shows the full trail, `leaf` only the node, `count` only a total. */
  display?: CascadeSelectValueDisplay;
  maxSegments?: number;
  collapse?: CascadeSelectCollapse;
  separator?: React.ReactNode;
  /** Renders the selected node's icon before the trail. */
  showIcon?: boolean;
  placeholder?: React.ReactNode;
  /** Replaces the whole rendering. Receives the resolved selection and path. */
  children?: (selected: CascadeSelectNode[], path: CascadeSelectNode[]) => React.ReactNode;
}

/**
 * Trigger display. Defaults to the collapsed selection path rather than a bare
 * leaf label, which in a nested picker is frequently ambiguous.
 */
function CascadeSelectValue({
  className,
  display = "path",
  maxSegments = 3,
  collapse = "middle",
  separator,
  showIcon = true,
  placeholder,
  children,
  render,
  ...props
}: CascadeSelectValueProps) {
  const { labels, multiple, resolveNode } = useCascadeSelectActions();
  const { index, selectedValues } = useCascadeSelectState();

  // `resolveNode`, not `index.byValue`: a selection missing from `items` (async
  // children, a removed item) must still render a label, not an empty trigger.
  const selected = selectedValues.map(resolveNode);

  const resolvedPath =
    selectedValues.length === 1 ? getCascadeSelectPath(index, selectedValues[0]) : [];
  // No ancestor chain: fall back to the node so `display="path"` shows a leaf.
  const path = resolvedPath.length > 0 ? resolvedPath : selected.length === 1 ? selected : [];

  let content: React.ReactNode;

  if (children) {
    content = children(selected, path);
  } else if (selectedValues.length === 0) {
    content = <span className="truncate text-muted-foreground">{placeholder}</span>;
  } else if (display === "count" || (multiple && selectedValues.length > 1)) {
    content = labels.selectedCount(selectedValues.length);
  } else {
    const leaf = path[path.length - 1] ?? selected[0];
    const segments =
      display === "leaf"
        ? [{ type: "node" as const, node: leaf }]
        : collapseCascadeSelectPath(path, { maxSegments, collapse });

    content = (
      <>
        {showIcon && leaf?.icon ? (
          <span
            data-slot="cascade-select-value-icon"
            className="flex shrink-0 items-center text-muted-foreground"
          >
            {leaf.icon}
          </span>
        ) : null}
        {segments.map((segment, i) => (
          <React.Fragment key={segment.type === "node" ? segment.node?.value : `gap-${i}`}>
            {i > 0 ? (separator ?? <PathChevron />) : null}
            {segment.type === "ellipsis" ? (
              <span
                data-slot="cascade-select-value-ellipsis"
                title={segment.hidden.map((n) => n.label).join(` ${labels.pathSeparator} `)}
                className="shrink-0 text-muted-foreground"
              >
                &hellip;
              </span>
            ) : (
              <span className={cn("truncate", i < segments.length - 1 && "text-muted-foreground")}>
                {segment.node?.label}
              </span>
            )}
          </React.Fragment>
        ))}
      </>
    );
  }

  const defaultProps = {
    "data-slot": "cascade-select-value",
    className: cn("flex min-w-0 items-center gap-1 truncate", className),
    children: content,
  };

  return renderElement("span", mergeProps(defaultProps, props), render);
}

export {
  CascadeSelectNav,
  CascadeSelectBack,
  CascadeSelectBreadcrumb,
  CascadeSelectInput,
  CascadeSelectValue,
};
