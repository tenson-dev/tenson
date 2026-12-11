"use client";

import * as React from "react";

import type {
  CascadeSelectActionItem,
  CascadeSelectChangeReason,
  CascadeSelectFlatNode,
  CascadeSelectIndex,
  CascadeSelectLabels,
  CascadeSelectLoadState,
  CascadeSelectMode,
  CascadeSelectNode,
  CascadeSelectSearchScope,
} from "./types";

/**
 * Four contexts, not one: actions (config and callbacks, near-stable), state
 * (every keystroke), render (`renderItem` identity) and highlight (every arrow
 * key and pointer move). One combined context re-rendered every row on every
 * keystroke, which is what made `React.memo` on the row worth nothing.
 */

export interface CascadeSelectColumn<T = unknown> {
  parent: CascadeSelectNode<T> | null;
  items: CascadeSelectNode<T>[];
  depth: number;
  /** The node in this column that is drilled into, if any. */
  activeValue: string | null;

  active: boolean;
}

export interface CascadeSelectItemState<T = unknown> {
  branch: boolean;
  selected: boolean;
  /** The node's own flag or a disabled ancestor's, as `isCascadeSelectDisabled`. */
  disabled: boolean;
  depth: number;
  count: number;
  /** Ancestor chain, root first. Populated for deep and global search rows. */
  path: CascadeSelectNode<T>[];
}

/**
 * Everything derived from the query, the path and the selection. One keystroke
 * rebuilds most of it, so never subscribe to it from a row.
 */
export interface CascadeSelectStateContextValue<T = unknown> {
  /** Same `useMemo` identity as the actions context's `index`. */
  index: CascadeSelectIndex<T>;
  path: string[];
  expanded: ReadonlySet<string>;
  query: string;
  currentParent: CascadeSelectNode<T> | null;
  /** Rows for the current level, already filtered. */
  levelItems: CascadeSelectNode<T>[];
  deepResults: CascadeSelectNode<T>[] | null;
  /** Items registered with the active combobox list. */
  renderedItems: CascadeSelectNode<T>[];
  columns: CascadeSelectColumn<T>[];
  treeRows: CascadeSelectFlatNode<T>[];
  selectedValues: string[];
  /** Selected nodes below each value, at any depth. Absent means zero. */
  selectedDescendants: ReadonlyMap<string, number>;
  /**
   * Per level, keyed by parent value or `CASCADE_SELECT_ROOT_KEY`. MEMBERSHIP is the
   * discriminator: no entry means never fetched, an entry with no `loading`, no
   * `error` and no children means fetched and genuinely empty.
   */
  loadStates: ReadonlyMap<string, CascadeSelectLoadState>;
  /** Async search, `null` when idle. Separate: a search belongs to no level. */
  searchState: CascadeSelectLoadState | null;
  announcement: string;
}

const CascadeSelectStateContext = React.createContext<CascadeSelectStateContextValue | undefined>(
  undefined,
);

/**
 * One provider serves every `T`, so the context holds an erased `unknown` value
 * and this cast restores it. The primitive never inspects the payload.
 */
export function useCascadeSelectState<T = unknown>(): CascadeSelectStateContextValue<T> {
  const context = React.useContext(CascadeSelectStateContext);
  if (!context) {
    throw new Error("useCascadeSelectState must be used within a CascadeSelect");
  }
  return context as unknown as CascadeSelectStateContextValue<T>;
}

/**
 * Config and callbacks, slow enough that a memoised row can subscribe: the
 * mutators are `[]`-dep callbacks over a latest-props ref. The predicates are
 * the exception, read DURING RENDER where a ref written in an effect would
 * return the previous commit's answer, so each is memoised on its own input.
 */
export interface CascadeSelectActionsContextValue<T = unknown> {
  index: CascadeSelectIndex<T>;
  mode: CascadeSelectMode;
  multiple: boolean;
  /** Multi-select only: a commit propagates over the LOADED subtree. */
  cascade: boolean;
  /** Whether a BRANCH is committable. Per-LIST: the check gutter is a COLUMN. */
  branchesSelectable: boolean;
  /** Draws the SINGLE-SELECT check and its gutter. Ignored in multi-select. */
  indicator: boolean;
  expandTrigger?: "click" | "hover";
  actions: CascadeSelectActionItem[];
  searchScope: CascadeSelectSearchScope;
  maxHeight?: number | string;
  inline: boolean;
  invalid: boolean;
  id?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  triggerElement: HTMLButtonElement | null;
  setTriggerElement: (element: HTMLButtonElement | null) => void;
  /**
   * Id prefix; columns are `${baseId}-column-${depth}`. The SCHEME is contract:
   * the filters primitive's `FilterMenuPinKeeper` restores its highlight across
   * a live re-pin through `${baseId}-column-0` and the `cascade-select-item` slot.
   */
  baseId: string;
  labels: CascadeSelectLabels;

  /** Windowing stays enabled at the current level while a query narrows the list. */
  virtualized: boolean;
  /** Mounts a windowing renderer, returns its unregister. LAYOUT effect only. */
  registerVirtualRenderer: () => () => void;
  /** The root's `virtualize` prop. `undefined` means "decide by count". */
  virtualize?: boolean;
  virtualizeThreshold: number;
  estimateRowSize: number;
  overscan: number;

  /** Tells "this level is empty" from "not fetched yet" before a load state. */
  hasLoader: boolean;
  /** Next page of a level. Latched: a page with nothing new is not re-asked. */
  loadMore: (parentKey: string) => void;
  retryLevel: (parentKey: string) => void;
  /** Re-runs a failed server search (`onSearch`) for the current query. */
  retrySearch: () => void;
  /**
   * Evicts one level's async cache, `null` for the root, so membership reads
   * never-loaded. A level that is on screen when evicted refetches at once.
   */
  invalidateLevel: (value: string | null) => void;

  /** Index as of the last commit. Use in the stable callbacks, not `index`. */
  getIndex: () => CascadeSelectIndex<T>;
  getState: () => CascadeSelectStateContextValue<T>;
  /** Highlighted row or null. A getter: the highlight moves per arrow key. */
  getHighlighted: () => CascadeSelectNode<T> | null;
  highlightItem: (node: CascadeSelectNode<T> | null) => boolean;

  setPath: (next: string[] | ((prev: string[]) => string[])) => void;
  pushLevel: (value: string) => void;
  popLevel: () => void;
  goToDepth: (depth: number) => void;
  toggleExpanded: (value: string) => void;
  /**
   * Registers a footer submenu as open or closed. `Combobox` has no
   * `FloatingTree`, so one Escape would dismiss the flyout AND the cascade-select;
   * the root's `onOpenChange` guard cancels the close while any is open, from a
   * ref so it reads as of that event without re-rendering the root.
   */
  setFlyoutOpen: (key: string, open: boolean) => void;
  hasOpenFlyout: () => boolean;
  setQuery: (next: string) => void;
  /**
   * Replaces the selection. `onValueChange` diffs it against the current one
   * for its node and reason; pass `reason` only when the caller knows better.
   */
  setSelection: (values: string[], reason?: CascadeSelectChangeReason) => void;
  /** Commits a node, for rows outside the listbox such as ancestor columns. */
  commit: (node: CascadeSelectNode<T>) => void;
  navigate: (node: CascadeSelectNode<T>) => void;
  /** Into `node` as a child of `depth`, replacing anything deeper. */
  navigateAt: (node: CascadeSelectNode<T>, depth: number) => void;
  /** Never undefined: falls back to a remembered label, then a synthetic node. */
  resolveNode: (value: string) => CascadeSelectNode<T>;
  isBranch: (node: CascadeSelectNode<T>) => boolean;
  isSelectable: (node: CascadeSelectNode<T>) => boolean;
  /**
   * The node or an ancestor is `disabled`. Rows render it disabled; row
   * presses, keys, `commit`, `navigate`, `navigateAt` and a held navigation
   * refuse it. `pushLevel`, `setPath`, `toggleExpanded` and `setSelection` are
   * raw setters and do not ask.
   */
  isDisabled: (node: CascadeSelectNode<T>) => boolean;
  isSelected: (node: CascadeSelectNode<T>) => boolean;
  /** Always `false` without `cascade`: partial selection needs propagation. */
  isIndeterminate: (node: CascadeSelectNode<T>) => boolean;
  /**
   * O(1) read of `selectedDescendants`; a memoised row may not subscribe.
   * Unlike `isIndeterminate` this answers in every mode.
   */
  selectedDescendantCount: (node: CascadeSelectNode<T>) => number;
}

const CascadeSelectActionsContext = React.createContext<
  CascadeSelectActionsContextValue | undefined
>(undefined);

export function useCascadeSelectActions<T = unknown>(): CascadeSelectActionsContextValue<T> {
  const context = React.useContext(CascadeSelectActionsContext);
  if (!context) {
    throw new Error("useCascadeSelectActions must be used within a CascadeSelect");
  }
  return context as unknown as CascadeSelectActionsContextValue<T>;
}

/**
 * Their own context, republished every render. They cannot ride on the actions
 * context: an inline closure read off a memoised object is whichever closure
 * that object captured, so the row would call a stale prop over stale state.
 */
export interface CascadeSelectRenderContextValue<T = unknown> {
  renderItem?: (node: CascadeSelectNode<T>, state: CascadeSelectItemState<T>) => React.ReactNode;
  renderLabel?: (node: CascadeSelectNode<T>, state: CascadeSelectItemState<T>) => React.ReactNode;
}

const CascadeSelectRenderContext = React.createContext<CascadeSelectRenderContextValue>({});

export function useCascadeSelectRender<T = unknown>(): CascadeSelectRenderContextValue<T> {
  return React.useContext(CascadeSelectRenderContext) as CascadeSelectRenderContextValue<T>;
}

export interface CascadeSelectHighlight {
  index: number;
  value: string | null;
}

/**
 * An external store, deliberately NOT React state: `onItemHighlighted` fires on
 * every arrow key AND every pointer move over the list, so `setState` would
 * re-render the whole root at mousemove rate. A store re-renders subscribers
 * only, which inside the primitive is the virtualizer.
 */
export interface CascadeSelectHighlightStore {
  subscribe: (onStoreChange: () => void) => () => void;
  getSnapshot: () => CascadeSelectHighlight;
  set: (next: CascadeSelectHighlight) => void;
}

const NO_HIGHLIGHT: CascadeSelectHighlight = { index: -1, value: null };

export function createCascadeSelectHighlightStore(): CascadeSelectHighlightStore {
  let snapshot: CascadeSelectHighlight = NO_HIGHLIGHT;
  const listeners = new Set<() => void>();

  return {
    subscribe(onStoreChange) {
      listeners.add(onStoreChange);
      return () => {
        listeners.delete(onStoreChange);
      };
    },
    // The SAME object until something changes; `useSyncExternalStore` needs it.
    getSnapshot() {
      return snapshot;
    },
    set(next) {
      if (next.index === snapshot.index && next.value === snapshot.value) return;
      snapshot = next;
      for (const listener of listeners) listener();
    },
  };
}

/** Shared and permanently empty, so the hook degrades outside a `CascadeSelect`. */
const FALLBACK_HIGHLIGHT_STORE = createCascadeSelectHighlightStore();

const CascadeSelectHighlightContext =
  React.createContext<CascadeSelectHighlightStore>(FALLBACK_HIGHLIGHT_STORE);

/** Subscribes to the highlight. Re-renders ONLY the calling component. */
export function useCascadeSelectHighlight(): CascadeSelectHighlight {
  const store = React.useContext(CascadeSelectHighlightContext);
  return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export {
  CascadeSelectActionsContext,
  CascadeSelectHighlightContext,
  CascadeSelectRenderContext,
  CascadeSelectStateContext,
};
