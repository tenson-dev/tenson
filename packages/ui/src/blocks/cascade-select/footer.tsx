"use client";

import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { isRTL } from "@ui-sdk/core";
import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/popover";
import { cn } from "cn";
import * as React from "react";

import { useCascadeSelectActions } from "./context";
import { CASCADE_SELECT_ACTION_CLASS, CascadeSelectGroup, CascadeSelectLabel } from "./items";
import { CASCADE_SELECT_LIST_PAD_CLASS, getCascadeSelectFooterStops } from "./tree";
import type { CascadeSelectActionItem } from "./types";

/**
 * Keys the option list acts on, swallowed at the footer boundary. Escape and
 * Tab are absent on purpose: Escape must reach the root, Tab must keep moving.
 */
const FOOTER_SWALLOWED_KEYS = new Set([
  "Enter",
  " ",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

export type CascadeSelectFooterProps = React.ComponentProps<"fieldset">;

/**
 * Actions pinned below the list, a SIBLING of `CascadeSelectList`. Children win
 * over the root's `actions` prop; with neither it renders nothing.
 */
function CascadeSelectFooter({
  className,
  children,
  onKeyDown,
  ...props
}: CascadeSelectFooterProps) {
  const { actions, labels } = useCascadeSelectActions();
  const hasChildren = React.Children.count(children) > 0;

  const handleKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLFieldSetElement>) => {
      onKeyDown?.(event);
      if (event.defaultPrevented) return;
      if (!FOOTER_SWALLOWED_KEYS.has(event.key)) return;
      event.stopPropagation();

      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const footer = event.currentTarget;
      const stops = getCascadeSelectFooterStops(footer);
      const active = document.activeElement as HTMLElement | null;
      const index = active ? stops.indexOf(active) : -1;
      if (index === -1) return;
      event.preventDefault();
      const next = event.key === "ArrowDown" ? stops[index + 1] : stops[index - 1];
      if (next) {
        next.focus();
        return;
      }
      if (event.key === "ArrowUp" && index > 0) return;
      footer
        .closest<HTMLElement>('[data-slot="cascade-select-panel"]')
        ?.querySelector<HTMLElement>('[data-slot="combobox-input"]')
        ?.focus();
    },
    [onKeyDown],
  );

  if (!hasChildren && actions.length === 0) return null;

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Arrow keys bubble from the footer buttons.
    <fieldset
      data-slot="cascade-select-footer"
      aria-label={labels.actionsLabel}
      onKeyDown={handleKeyDown}
      className={cn(
        "flex shrink-0 flex-col gap-0.5 border-t border-border/60",
        /* The LIST's padding, not a flat `p-1`: with a padding of its own the
           two columns of text were 2px out in luma and sera and 4px out in
           lyra. It also gives a separator in here a number to cancel. */
        CASCADE_SELECT_LIST_PAD_CLASS,
        "p-(--cascade-select-list-pad)",
        className,
      )}
      {...props}
    >
      {hasChildren ? children : <CascadeSelectFooterActions actions={actions} />}
    </fieldset>
  );
}

function CascadeSelectFooterActions({ actions }: { actions: CascadeSelectActionItem[] }) {
  return (
    <>
      {actions.map((action, i) =>
        action.items?.length ? (
          <CascadeSelectSubmenu key={actionKey(action, i)}>
            <CascadeSelectSubmenuTrigger icon={action.icon} disabled={action.disabled}>
              {action.label}
            </CascadeSelectSubmenuTrigger>
            <CascadeSelectSubmenuContent>
              <CascadeSelectActionList items={action.items} />
            </CascadeSelectSubmenuContent>
          </CascadeSelectSubmenu>
        ) : (
          <CascadeSelectAction
            key={actionKey(action, i)}
            icon={action.icon}
            disabled={action.disabled}
            onSelect={action.onSelect}
          >
            {action.label}
          </CascadeSelectAction>
        ),
      )}
    </>
  );
}

function actionKey(action: CascadeSelectActionItem, index: number): string {
  if (action.value != null) return action.value;
  if (typeof action.label === "string") return action.label;
  return String(index);
}

/**
 * Consecutive entries sharing a `group`, as runs not buckets: two separated
 * runs with the same name stay two, so the author's order survives.
 */
function groupActionRuns(
  items: CascadeSelectActionItem[],
): { group?: string; items: CascadeSelectActionItem[] }[] {
  const runs: { group?: string; items: CascadeSelectActionItem[] }[] = [];
  for (const item of items) {
    const last = runs[runs.length - 1];
    if (last && last.group === item.group) last.items.push(item);
    else runs.push({ group: item.group, items: [item] });
  }
  return runs;
}

/**
 * Flyout body for a data-driven submenu. A named run becomes a real
 * `CascadeSelectGroup`; unnamed runs stay unwrapped, as an unnamed group is noise.
 */
function CascadeSelectActionList({ items }: { items: CascadeSelectActionItem[] }) {
  const { close } = useCascadeSelectSubmenu();
  const runs = React.useMemo(() => groupActionRuns(items), [items]);

  const renderAction = (item: CascadeSelectActionItem, i: number) => (
    <CascadeSelectAction
      key={actionKey(item, i)}
      icon={item.icon}
      disabled={item.disabled}
      onSelect={() => {
        item.onSelect?.();
        /* Closes behind the command, or the entries would read as toggles. */
        close();
      }}
    >
      {item.label}
    </CascadeSelectAction>
  );

  return (
    <>
      {runs.map((run, runIndex) =>
        run.group ? (
          <CascadeSelectGroup key={`${run.group}-${runIndex}`} className="gap-0.5">
            <CascadeSelectLabel>{run.group}</CascadeSelectLabel>
            {run.items.map(renderAction)}
          </CascadeSelectGroup>
        ) : (
          <React.Fragment key={`run-${runIndex}`}>{run.items.map(renderAction)}</React.Fragment>
        ),
      )}
    </>
  );
}

export interface CascadeSelectActionProps extends Omit<React.ComponentProps<"button">, "onSelect"> {
  icon?: React.ReactNode;
  /** Fires on press, after `onClick`, and not at all when disabled. */
  onSelect?: () => void;
}

// A command remains visible even when the search matches no options. Keeping
// disabled commands focusable lets users discover the actions in the footer.
function CascadeSelectAction({
  className,
  icon,
  children,
  onSelect,
  onClick,
  onKeyDown,
  disabled,
  ...props
}: CascadeSelectActionProps) {
  // Set by `CascadeSelectSubmenuContent`: a plain button in the footer's Tab ring,
  // a roving-focus `menuitem` inside a flyout, never both.
  const inMenu = React.useContext(CascadeSelectMenuContext);

  const handleClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      // Before the consumer's handler: a disabled command runs none of them.
      if (disabled) {
        event.preventDefault();
        return;
      }
      onClick?.(event);
      if (event.defaultPrevented) return;
      onSelect?.();
    },
    [disabled, onClick, onSelect],
  );

  const handleKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (disabled) {
        // The two keys a `<button>` activates on, and only those.
        if (event.key === "Enter" || event.key === " ") event.preventDefault();
        return;
      }
      onKeyDown?.(event);
    },
    [disabled, onKeyDown],
  );

  return (
    <button
      type="button"
      data-slot="cascade-select-action"
      /* Conditional spread: `false` would publish `aria-disabled="false"`. */
      {...(disabled ? { "aria-disabled": true, "data-disabled": "" } : null)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      /* Conditional spread, so a consumer's own `role` or `tabIndex` wins. */
      {...(inMenu ? { role: "menuitem" as const, tabIndex: -1 } : null)}
      className={cn(CASCADE_SELECT_ACTION_CLASS, className)}
      {...props}
    >
      {icon ? (
        <span
          data-slot="cascade-select-action-icon"
          className="flex shrink-0 items-center justify-center text-muted-foreground"
        >
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate text-start">{children}</span>
    </button>
  );
}

interface CascadeSelectSubmenuContextValue {
  rowRef: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  setOpen: (open: boolean) => void;
  close: () => void;
  /** Names the flyout: a menu is labelled by the control that opens it. */
  triggerId: string;

  keyboardRef: React.RefObject<boolean>;
}

/** Marks the subtree INSIDE a flyout. See `inMenu` in `CascadeSelectAction`. */
const CascadeSelectMenuContext = React.createContext(false);

/**
 * Every entry a menu's roving focus may land on, in DOM order, read from the
 * DOM because the entries are whatever the consumer composed. A disabled
 * `CascadeSelectAction` is INCLUDED: it carries `aria-disabled`, not the native
 * attribute, so `:not([disabled])` excludes only a consumer's own natively
 * disabled `menuitem`, which cannot take focus.
 */
function menuItems(popup: HTMLElement | null): HTMLElement[] {
  if (!popup) return [];
  return Array.from(popup.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'));
}

const CascadeSelectSubmenuContext = React.createContext<
  CascadeSelectSubmenuContextValue | undefined
>(undefined);

/** The flyout's own state. `close()` is the one a custom entry usually wants. */
export function useCascadeSelectSubmenu(): CascadeSelectSubmenuContextValue {
  const context = React.useContext(CascadeSelectSubmenuContext);
  if (!context) {
    throw new Error("useCascadeSelectSubmenu must be used within a CascadeSelectSubmenu");
  }
  return context;
}

export interface CascadeSelectSubmenuProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: React.ReactNode;
}

/**
 * A footer row plus the flyout it opens. Registers with the cascade-select root
 * while open, which turns one Escape into two. Cleared in an EFFECT, so the
 * flyout still reads as open during the event that closed it.
 */
function CascadeSelectSubmenu({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  children,
}: CascadeSelectSubmenuProps) {
  const { setFlyoutOpen } = useCascadeSelectActions();
  const key = React.useId();
  const triggerId = React.useId();
  const rowRef = React.useRef<HTMLButtonElement | null>(null);
  const keyboardRef = React.useRef(false);
  const [uncontrolled, setUncontrolled] = React.useState(defaultOpen);
  const open = openProp ?? uncontrolled;

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (openProp == null) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [openProp, onOpenChange],
  );

  const close = React.useCallback(() => setOpen(false), [setOpen]);

  React.useEffect(() => {
    setFlyoutOpen(key, open);
    return () => setFlyoutOpen(key, false);
  }, [setFlyoutOpen, key, open]);

  const context = React.useMemo<CascadeSelectSubmenuContextValue>(
    () => ({ rowRef, open, setOpen, close, triggerId, keyboardRef }),
    [open, setOpen, close, triggerId],
  );

  return (
    <CascadeSelectSubmenuContext.Provider value={context}>
      <Popover
        open={open}
        onOpenChange={setOpen}
        /* NEVER modal: it would disable the combobox that owns it. */
        modal={false}
      >
        {children}
      </Popover>
    </CascadeSelectSubmenuContext.Provider>
  );
}

export interface CascadeSelectSubmenuTriggerProps extends Omit<
  React.ComponentProps<"button">,
  "onSelect"
> {
  icon?: React.ReactNode;
}

type CascadeSelectSubmenuTriggerClickEvent = Parameters<
  NonNullable<React.ComponentProps<typeof PopoverTrigger>["onClick"]>
>[0];

function CascadeSelectSubmenuTrigger({
  className,
  icon,
  children,
  onKeyDown,
  onClick,
  disabled,
  ...props
}: CascadeSelectSubmenuTriggerProps) {
  const { labels } = useCascadeSelectActions();
  const { rowRef, setOpen, triggerId, keyboardRef } = useCascadeSelectSubmenu();

  const handleClick = React.useCallback(
    (event: CascadeSelectSubmenuTriggerClickEvent) => {
      if (disabled) {
        event.preventDefault();
        event.preventDefault();
        return;
      }
      onClick?.(event);
    },
    [disabled, onClick],
  );

  const handleKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (disabled) {
        if (event.key === "Enter" || event.key === " ") event.preventDefault();
        return;
      }

      onKeyDown?.(event);
      if (event.defaultPrevented) return;

      // The opening key points AT the flyout, so it flips with the writing
      // direction; ArrowDown stays "next command". Resolved per keydown, never
      // `useDirection()` alone: with no provider that answers "ltr" in RTL.
      const openKey = isRTL(event.currentTarget) ? "ArrowLeft" : "ArrowRight";

      // Enter and Space open through the button's own click, so only FLAGGED.
      if (event.key === "Enter" || event.key === " ") {
        keyboardRef.current = true;
        return;
      }

      if (event.key !== openKey) return;

      event.preventDefault();
      keyboardRef.current = true;
      setOpen(true);
    },
    [disabled, onKeyDown, setOpen, keyboardRef],
  );

  return (
    <PopoverTrigger
      ref={rowRef}
      id={triggerId}
      data-slot="cascade-select-submenu-trigger"
      aria-haspopup="menu"

      {...(disabled ? { "aria-disabled": true, "data-disabled": "" } : null)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn(
        CASCADE_SELECT_ACTION_CLASS,
        /* Painted while the flyout is open, as shadcn paints a SubTrigger.
           Keyed off `aria-expanded`, not shadcn's `data-[state=open]`: the
           popover trigger carries `aria-expanded` in both states. */
        "aria-expanded:bg-accent aria-expanded:text-accent-foreground",
        className,
      )}
      {...props}
    >
      {icon ? (
        <span
          data-slot="cascade-select-action-icon"
          className="flex shrink-0 items-center justify-center text-muted-foreground"
        >
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate text-start">{children}</span>
      {/* Nothing else says the row opens a MENU, not another tree level. */}
      <span className="sr-only">, {labels.submenuAffordance}</span>
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        strokeWidth={2}
        aria-hidden="true"
        /* Static: a rotating chevron is the DISCLOSURE convention, and this
           one opens to the SIDE and keeps pointing there the whole time. */
        className="-me-0.5 size-4 shrink-0 text-muted-foreground rtl:-scale-x-100"
      />
    </PopoverTrigger>
  );
}

export interface CascadeSelectSubmenuContentProps
  extends
    React.ComponentProps<typeof PopoverContent>,
    Pick<
      React.ComponentProps<typeof PopoverContent>,
      "side" | "align" | "sideOffset" | "alignOffset" | "children"
    > {
  children?: React.ReactNode;
}

type CascadeSelectSubmenuKeyEvent = Parameters<
  NonNullable<React.ComponentProps<typeof PopoverContent>["onKeyDown"]>
>[0];

function CascadeSelectSubmenuContent({
  className,
  children,
  onKeyDown,
  side = "inline-end",
  align = "end",
  sideOffset = 8,
  alignOffset = 0,
  ...props
}: CascadeSelectSubmenuContentProps) {
  const { rowRef, close, triggerId, keyboardRef } = useCascadeSelectSubmenu();
  const popupRef = React.useRef<HTMLDivElement | null>(null);
  const typeaheadRef = React.useRef({ buffer: "", at: 0 });

  const initialFocus = React.useCallback(() => {
    const byKeyboard = keyboardRef.current;
    keyboardRef.current = false;
    if (!byKeyboard) return undefined;
    return menuItems(popupRef.current)[0] ?? undefined;
  }, [keyboardRef]);

  const closeAndReturn = React.useCallback(() => {
    close();
    rowRef.current?.focus();
  }, [close, rowRef]);

  const handleKeyDown = React.useCallback(
    (event: CascadeSelectSubmenuKeyEvent) => {
      onKeyDown?.(event);
      // A DOM sibling of the combobox popup but a REACT descendant, so keys in
      // here reach its handlers unless stopped. Enter would commit a row.
      event.stopPropagation();
      if (event.defaultPrevented) return;

      const popup = popupRef.current;
      const items = menuItems(popup);
      if (items.length === 0) return;

      const active = document.activeElement as HTMLElement | null;
      const index = active ? items.indexOf(active) : -1;
      const move = (next: number) => {
        event.preventDefault();
        items[(next + items.length) % items.length]?.focus();
      };

      // Mirrors the open key on the SAME per-keydown answer as the trigger.
      const closeKey = isRTL(event.currentTarget) ? "ArrowRight" : "ArrowLeft";

      switch (event.key) {
        case "ArrowDown":
          return move(index + 1);
        case "ArrowUp":
          // From the popup itself (a pointer open) Up means the LAST entry.
          return move(index === -1 ? items.length - 1 : index - 1);
        case "Home":
          return move(0);
        case "End":
          return move(items.length - 1);
        case closeKey:
          event.preventDefault();
          return closeAndReturn();
        case "Tab":
          // A menu never holds Tab: it closes and focus carries on from its row.
          close();
          rowRef.current?.focus();
          return;
        default:
          break;
      }

      // Typeahead, after the switch so it can never swallow a navigation key.
      if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
      const now = event.timeStamp;
      const state = typeaheadRef.current;
      state.buffer = now - state.at > 500 ? event.key : state.buffer + event.key;
      state.at = now;
      const prefix = state.buffer.toLowerCase();
      const from = index === -1 ? 0 : index;
      // Starts AFTER the current entry so one letter cycles rather than sticks.
      const ordered = [
        ...items.slice(state.buffer.length > 1 ? from : from + 1),
        ...items.slice(0, state.buffer.length > 1 ? from : from + 1),
      ];
      const hit = ordered.find((item) =>
        (item.textContent ?? "").trim().toLowerCase().startsWith(prefix),
      );
      if (hit) {
        event.preventDefault();
        hit.focus();
      }
    },
    [onKeyDown, close, closeAndReturn, rowRef],
  );

  return (
    <PopoverContent
      side={side}
      align={align}
      sideOffset={sideOffset}
      alignOffset={alignOffset}
      ref={popupRef}
      initialFocus={initialFocus}
      data-slot="cascade-select-submenu-content"
      /* Roving focus, named by the row that opens it. `tabIndex={-1}` lets
             a pointer open park focus here without adding a Tab stop. */
      render={(slotProps) => <div {...slotProps} role="menu" />}
      aria-orientation="vertical"
      aria-labelledby={triggerId}
      tabIndex={-1}
      onKeyDown={handleKeyDown}

      className={cn(
        "max-h-(--available-height) w-max max-w-(--available-width) min-w-48 gap-0.5 overflow-y-auto",
        CASCADE_SELECT_LIST_PAD_CLASS,
        "p-(--cascade-select-list-pad)",
        className,
      )}
      {...props}
    >
      <CascadeSelectMenuContext.Provider value={true}>{children}</CascadeSelectMenuContext.Provider>
    </PopoverContent>
  );
}

/**
 * Whether the footer would render anything, for a wrapper (a separator, a grid
 * row) that has to make the same call `CascadeSelectFooter` already makes.
 */
export function useCascadeSelectHasActions(): boolean {
  const { actions } = useCascadeSelectActions();
  return actions.length > 0;
}

export {
  CascadeSelectAction,
  CascadeSelectFooter,
  CascadeSelectSubmenu,
  CascadeSelectSubmenuContent,
  CascadeSelectSubmenuTrigger,
};
