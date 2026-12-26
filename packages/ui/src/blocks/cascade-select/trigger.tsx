"use client";

import { ArrowDown01Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@tenson/ui/components/button";
import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import { cn } from "cn";
import * as React from "react";

import { useCascadeSelectActions, useCascadeSelectState } from "./context";
import {
  applyCascadeSelection,
  cascadeSelectDevelopment,
  collapseCascadeSelectPath,
  findAmbiguousCascadeSelectLabels,
  getCascadeSelectCheckedValues,
  getCascadeSelectPath,
  warnCascadeSelectOnce,
  type CascadeSelectCheckedStrategy,
} from "./tree";
import type { CascadeSelectNode } from "./types";

/** `Trigger.Props` stops short of `ref`, so it is intersected in, as the
 * shadcn combobox wrapper also does: a form library needs a ref here, and
 * `onBlur`, the "touched" signal, lands here too. */
export interface CascadeSelectTriggerProps extends Omit<
  React.ComponentProps<typeof ComboboxPrimitive.ComboboxTrigger>,
  "children"
> {
  children?: React.ReactNode;
  /** Hides the trailing chevron, for a trigger that supplies its own. */
  showIcon?: boolean;
}

export function CascadeSelectTrigger({
  className,
  children,
  showIcon = true,
  ref,
  ...props
}: CascadeSelectTriggerProps) {
  const { invalid, id, triggerElement, setTriggerElement } = useCascadeSelectActions();
  const setTrigger = React.useCallback(
    (node: HTMLButtonElement | null) => {
      setTriggerElement(node);
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref, setTriggerElement],
  );

  React.useEffect(() => {
    if (!cascadeSelectDevelopment) return;
    const element = triggerElement;
    if (!element) return;
    const named =
      element.hasAttribute("aria-label") ||
      element.hasAttribute("aria-labelledby") ||
      element.closest("label") !== null ||
      (element.id !== "" &&
        element.ownerDocument.querySelector(`label[for="${CSS.escape(element.id)}"]`) !== null);
    if (named) return;
    warnCascadeSelectOnce(
      "trigger-unnamed",
      "`CascadeSelectTrigger` has no accessible name. Its contents are the field's VALUE - they change with the selection - so a screen reader hears what is picked but never what the field is for. Pass `aria-label` or `aria-labelledby`, or reference the trigger's `id` from a `<label>`.",
    );
  });

  return (
    <ComboboxPrimitive.ComboboxTrigger
      ref={setTrigger}
      id={id}
      render={<Button variant="outline" />}
      data-slot="cascade-select-trigger"
      /* Conditional spread: an explicit `undefined` would DELETE whatever a
         `Field` wrapper had already put here. */
      {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : null)}
      className={cn("max-w-full justify-between", TRIGGER_ICON_FALLBACK_CLASS, className)}
      {...props}
    >
      {children}
      {showIcon ? (
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          strokeWidth={2}
          className={`${TRIGGER_ICON_CLASS} pointer-events-none shrink-0`}
        />
      ) : null}
    </ComboboxPrimitive.ComboboxTrigger>
  );
}

/** Icon size for a combobox surface: 14px in mira and sera, 16px elsewhere. */
const TRIGGER_ICON_CLASS = "text-muted-foreground size-4";

/** The same ladder, applied only to trigger children that carry no size. */
const TRIGGER_ICON_FALLBACK_CLASS = "[&_svg:not([class*='size-'])]:size-4";

const CHIPS_CLASS = cn(
  "flex min-h-9 flex-wrap items-center gap-1 rounded-lg border border-input bg-background px-2.5 py-1 text-sm transition-colors",
  "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 data-invalid:border-destructive data-invalid:ring-3 data-invalid:ring-destructive/20",
  "has-data-[slot=combobox-chip]:px-1",
);

const CHIP_CLASS =
  "flex h-5.25 w-fit items-center justify-center gap-1 rounded-sm bg-muted px-1.5 text-xs font-medium whitespace-nowrap text-foreground has-data-[slot=combobox-chip-remove]:pe-0";

const CHIP_REMOVE_CLASS = "-ms-1 opacity-50 hover:opacity-100";

/** Ref for the chips container: they replace the trigger, so the popup has to
 * be anchored to them. Hand it to `CascadeSelectContent`'s `anchor`. */
export function useCascadeSelectAnchor() {
  return React.useRef<HTMLDivElement | null>(null);
}

export interface CascadeSelectChipsProps
  extends
    Omit<React.ComponentProps<typeof ComboboxPrimitive.ComboboxChips>, "children">,
    Pick<React.ComponentPropsWithRef<"div">, "ref"> {
  /** Shown in place of the chips when nothing is selected. */
  placeholder?: React.ReactNode;
  /**
   * How a `cascade` selection is condensed into chips. DISPLAY ONLY: the
   * stored value stays the full closure, which keeps a row's checked state an
   * O(1) lookup. `"all"` (default) is one chip per value, `"parent"` collapses
   * a fully selected branch, `"child"` chips only the deepest frontier.
   * Removing a condensed chip removes its whole closure and reconciles.
   */
  strategy?: CascadeSelectCheckedStrategy;

  children?: React.ReactNode | ((nodes: CascadeSelectNode[]) => React.ReactNode);
}

/**
 * The multi-select trigger surface: one removable chip per selection, where
 * `CascadeSelectValue` would collapse to "3 selected". A component rather than a
 * recipe because of three easy misses: the popup anchored to the chips, an
 * accessible name on every remove button, and labels that disambiguate when
 * two branches use the same one.
 *
 * ```tsx
 * const anchor = useCascadeSelectAnchor()
 * <CascadeSelect multiple items={items}>
 *   <CascadeSelectChips ref={anchor} placeholder="Select attributes" />
 *   <CascadeSelectContent anchor={anchor}>...</CascadeSelectContent>
 * </CascadeSelect>
 * ```
 */
export function CascadeSelectChips({
  className,
  children,
  placeholder,
  strategy = "all",
  ...props
}: CascadeSelectChipsProps) {
  const { labels, multiple, invalid, resolveNode, index, isSelectable, setSelection } =
    useCascadeSelectActions();
  const { selectedValues } = useCascadeSelectState();

  React.useEffect(() => {
    if (!cascadeSelectDevelopment) return;
    if (multiple) return;
    warnCascadeSelectOnce(
      "chips-without-multiple",
      "`CascadeSelectChips` renders one chip per selection and there is only ever one without `multiple`. Use `CascadeSelectValue` for a single-select trigger.",
    );
  }, [multiple]);

  // DERIVED display: the selection stays the full closure, the chips condense.
  const displayedValues =
    strategy === "all"
      ? selectedValues
      : getCascadeSelectCheckedValues(index, selectedValues, strategy);

  // Not memoised: one entry per SELECTION, not per row, so the pass is short.
  const nodes = displayedValues.map(resolveNode);
  const ambiguous = findAmbiguousCascadeSelectLabels(nodes);

  const removeClosure = (node: CascadeSelectNode) => {
    setSelection(
      applyCascadeSelection(index, selectedValues, node.value, false, isSelectable),
      "deselect",
    );
  };

  const content = typeof children === "function" ? children(nodes) : children;

  return (
    <ComboboxPrimitive.ComboboxChips
      data-slot="cascade-select-chips"
      /* An unnamed `role="toolbar"` announces as just "toolbar". */
      aria-label={labels.chipsLabel}
      /* Conditional spread: the error treatment is keyed on
         `has-aria-invalid:`, so the attribute must be absent, not empty. */
      {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : null)}
      className={cn(CHIPS_CLASS, className)}
      {...props}
    >
      {content ??
        (nodes.length === 0 ? (
          <span
            data-slot="cascade-select-chips-placeholder"
            className="truncate text-muted-foreground"
          >
            {placeholder}
          </span>
        ) : (
          nodes.map((node) => (
            <CascadeSelectChip
              key={node.value}
              node={node}
              showPath={ambiguous.has(node.value)}

              {...(strategy !== "all" ? { onRemove: () => removeClosure(node) } : null)}
            />
          ))
        ))}
    </ComboboxPrimitive.ComboboxChips>
  );
}

export interface CascadeSelectChipProps extends Omit<
  React.ComponentProps<typeof ComboboxPrimitive.ComboboxChip>,
  "children" | "value"
> {
  node: CascadeSelectNode;
  /** Prefix the label with its ancestor trail. */
  showPath?: boolean;
  /** Trail segments to show, the node itself included. */
  maxSegments?: number;
  /** Hides the remove button, for a read-only chip. */
  showRemove?: boolean;

  onRemove?: () => void;
  /** Replaces the chip's label. The remove button is still rendered. */
  children?: React.ReactNode;
}

type CascadeSelectChipKeyEvent = Parameters<
  NonNullable<React.ComponentProps<typeof ComboboxPrimitive.ComboboxChip>["onKeyDown"]>
>[0];

type CascadeSelectChipRemoveClickEvent = Parameters<
  NonNullable<React.ComponentProps<typeof ComboboxPrimitive.ComboboxChipRemove>["onClick"]>
>[0];

export function CascadeSelectChip({
  className,
  node,
  showPath = false,
  maxSegments = 2,
  showRemove = true,
  onRemove,
  children,
  ...props
}: CascadeSelectChipProps) {
  const { labels, index } = useCascadeSelectActions();

  const chain = showPath ? getCascadeSelectPath(index, node.value) : [];
  const segments = collapseCascadeSelectPath(chain, {
    maxSegments,
    collapse: "start",
  });

  const label = segments.length
    ? segments
        .map((segment) => (segment.type === "node" ? segment.node.label : "…"))
        .join(` ${labels.pathSeparator} `)
    : node.label;

  return (
    <ComboboxPrimitive.ComboboxChip
      value={node}
      data-slot="cascade-select-chip"

      {...(onRemove
        ? {
            onKeyDown: (event: CascadeSelectChipKeyEvent) => {
              if (event.key !== "Backspace" && event.key !== "Delete") return;
              event.preventDefault();
              onRemove();
            },
          }
        : null)}
      className={cn(
        CHIP_CLASS,
        "has-disabled:pointer-events-none has-disabled:cursor-not-allowed has-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {children ?? <span className="truncate">{label}</span>}
      {showRemove ? (
        <ComboboxPrimitive.ComboboxChipRemove
          data-slot="cascade-select-chip-remove"
          /* Named after what the chip DISPLAYS, not the bare node label, or
             two disambiguated chips both announce "Remove Created at". */
          aria-label={labels.removeChip(label)}
          /* The pointer half of `onRemove`, same veto, same reason. */
          {...(onRemove
            ? {
                onClick: (event: CascadeSelectChipRemoveClickEvent) => {
                  event.preventDefault();
                  onRemove();
                },
              }
            : null)}
          className={CHIP_REMOVE_CLASS}
        >
          <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} className="pointer-events-none" />
        </ComboboxPrimitive.ComboboxChipRemove>
      ) : null}
    </ComboboxPrimitive.ComboboxChip>
  );
}
