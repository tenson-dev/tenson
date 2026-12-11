"use client";

import { ArrowDown01Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ChangeDetails } from "@ui-sdk/core";
import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import { mergeProps, renderElement, type RenderProp } from "@ui-sdk/react/primitive";
import { Button } from "@workspace/ui/components/button";
import { Combobox, ComboboxContent } from "@workspace/ui/components/combobox";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { cn } from "cn";
import * as React from "react";

import { useUiLocale } from "../../lib/locale";
import { useCascadeSelectLoader, useCascadeSelectLoadState } from "./async";
import type {
  CascadeSelectGetChildren,
  CascadeSelectOnSearch,
  CascadeSelectResolveValue,
} from "./async";
import {
  CascadeSelectActionsContext,
  CascadeSelectHighlightContext,
  CascadeSelectRenderContext,
  CascadeSelectStateContext,
  createCascadeSelectHighlightStore,
  useCascadeSelectActions,
  useCascadeSelectHighlight,
  useCascadeSelectRender,
  useCascadeSelectState,
} from "./context";
import type {
  CascadeSelectActionsContextValue,
  CascadeSelectColumn,
  CascadeSelectHighlight,
  CascadeSelectHighlightStore,
  CascadeSelectItemState,
  CascadeSelectRenderContextValue,
  CascadeSelectStateContextValue,
} from "./context";
import { resolveCascadeSelectLabels } from "./labels";
import {
  applyCascadeSelection,
  buildCascadeSelectIndex,
  CASCADE_SELECT_LIST_HEIGHT_CLASS,
  CASCADE_SELECT_LIST_PAD_CLASS,
  CASCADE_SELECT_ROOT_KEY,
  cascadeSelectDevelopment,
  CASCADE_SELECT_ROWS_CLASS,
  CASCADE_SELECT_SCROLL_CLASS,
  collapseCascadeSelectPath,
  createCascadeSelectMoreNode,
  filterCascadeSelectLevel,
  findAmbiguousCascadeSelectLabels,
  findCascadeSelectDataIssues,
  flattenCascadeSelectTree,
  focusCascadeSelectHome,
  getCascadeSelectCheckedValues,
  getCascadeSelectChildren,
  getCascadeSelectCount,
  getCascadeSelectIndeterminateFrom,
  getCascadeSelectListedValues,
  getCascadeSelectMoreParent,
  getCascadeSelectPath,
  getCascadeSelectSelectedDescendants,
  getCascadeSelectTabTarget,
  isCascadeSelectBranch,
  isCascadeSelectDisabled,
  isCascadeSelectMoreNode,
  isCascadeSelectSelectable,
  matchesCascadeSelectQuery,
  mergeCascadeSelectIndex,
  normalizeCascadeSelectQuery,
  searchCascadeSelectDeep,
  warnCascadeSelectOnce,
  withCascadeSelectMoreRow,
} from "./tree";
import type { CascadeSelectCheckedStrategy } from "./tree";
import type {
  CascadeSelectActionItem,
  CascadeSelectChangeDetails,
  CascadeSelectChangeReason,
  CascadeSelectFlatNode,
  CascadeSelectIndex,
  CascadeSelectLabels,
  CascadeSelectLoadState,
  CascadeSelectMode,
  CascadeSelectNode,
  CascadeSelectSearchScope,
  CascadeSelectSelectable,
} from "./types";

/** Stable `filteredItems` for a level swap; a fixed identity cannot loop. */

/** Stable empty array for the `actions` prop, so a cascade-select with no footer
 * does not republish the actions context on every render. */
const EMPTY_ACTIONS: CascadeSelectActionItem[] = [];

/** The `onSearch` scope of a global search: no path, so the whole tree. */
const GLOBAL_SEARCH_PATH: string[] = [];

// Word joiner. A polite region reads only MUTATIONS, so alternate it.
const ANNOUNCE_MARKER = "\u2060";

// Delay before a query result-count reaches the live region: polite
// announcements queue, and re-announcing per keystroke plays back stale
// counts. Only the count defers; every event-shaped one stays immediate.
const ANNOUNCE_DEBOUNCE = 150;

// Minimal controlled/uncontrolled resolver, hand-rolled because the repo has
// no shared `useControllableState`; the root needs it five times.
function useControllable<V>(
  controlled: V | undefined,
  defaultValue: V,
  onChange?: (value: V) => void,
  /** Prop name, used only by the development-time switching warning. */
  devName?: string,
): [V, (next: V | ((prev: V) => V)) => void] {
  const [uncontrolled, setUncontrolled] = React.useState(defaultValue);
  const isControlled = controlled !== undefined;
  const value = isControlled ? controlled : uncontrolled;

  // Switching controlled/uncontrolled mid-life strands half the state.
  const wasControlled = React.useRef(isControlled);
  React.useEffect(() => {
    if (!cascadeSelectDevelopment) return;
    if (wasControlled.current === isControlled || !devName) return;
    const from = wasControlled.current ? "controlled" : "uncontrolled";
    const to = isControlled ? "controlled" : "uncontrolled";
    wasControlled.current = isControlled;
    warnCascadeSelectOnce(
      `controlled-switch:${devName}`,
      `\`${devName}\` switched from ${from} to ${to}. Decide once: pass \`${devName}\` for the whole life of the component, or pass only the default and let the cascade-select own it.`,
    );
  }, [isControlled, devName]);

  // Written in an EFFECT: a discarded render would still have mutated a ref.
  const latest = React.useRef({ value, isControlled, onChange });
  React.useEffect(() => {
    latest.current = { value, isControlled, onChange };
  });

  // The last PROP seen: it differs from the optimistic advance exactly when a
  // controlled parent declines a change and re-renders nothing.
  const lastProp = React.useRef(controlled);
  React.useEffect(() => {
    lastProp.current = controlled;
  });

  const set = React.useCallback((next: V | ((prev: V) => V)) => {
    const current = latest.current.value;
    const resolved = typeof next === "function" ? (next as (prev: V) => V)(current) : next;
    if (Object.is(resolved, current)) {
      // Dedup against the last PROP, not the optimistic advance: a parent that
      // declines re-renders nothing, so deduping on the advance left the popup
      // un-dismissable from the second Escape on.
      if (!latest.current.isControlled || Object.is(resolved, lastProp.current)) {
        return;
      }
    }

    // Advance now so two updates in ONE batch compose, rather than the second
    // reading a stale value and its `Object.is` dedup dropping it.
    latest.current = { ...latest.current, value: resolved };

    if (!latest.current.isControlled) setUncontrolled(resolved);
    latest.current.onChange?.(resolved);
  }, []);

  return [value, set];
}

function shallowEqualRecords(a: object, b: object): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.is(left[key], right[key])) return false;
  }
  return true;
}

function shallowEqualItemLists(a: readonly object[], b: readonly object[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, index) => {
    const other = b[index];
    return item === other || (other !== undefined && shallowEqualRecords(item, other));
  });
}

// Reuses the previous value while the next merely says the same thing: an
// inline `labels`/`actions` otherwise republishes the actions context, and
// with it every row. Adjust-state-during-render, not a ref.
function useShallowStable<V>(value: V, equal: (a: V & object, b: V & object) => boolean): V {
  const [stable, setStable] = React.useState(value);
  if (Object.is(value, stable)) return stable;
  const comparable =
    typeof value === "object" && value !== null && typeof stable === "object" && stable !== null;
  if (comparable && equal(value as V & object, stable as V & object)) {
    return stable;
  }
  setStable(value);
  return value;
}

/** The pre-split shape, merged, so `useCascadeSelect()` returns what it always did. */
export interface CascadeSelectContextValue<T = unknown>
  extends CascadeSelectActionsContextValue<T>, CascadeSelectStateContextValue<T> {}

/**
 * The cascade-select's internals, typed for the caller's own item payload.
 * @deprecated Reads BOTH halves, so a caller re-renders on every keystroke.
 * Prefer `useCascadeSelectActions()` or `useCascadeSelectState()`. Kept for compat.
 */
export function useCascadeSelect<T = unknown>(): CascadeSelectContextValue<T> {
  const actions = useCascadeSelectActions<T>();
  const state = useCascadeSelectState<T>();

  return React.useMemo(() => ({ ...actions, ...state }), [actions, state]);
}

export interface CascadeSelectSelection<T = unknown> {
  /** The selected nodes, resolved. Empty when nothing is selected. */
  selected: CascadeSelectNode<T>[];
  /** Ancestor chain per selected node, root first, node last. */
  paths: CascadeSelectNode<T>[][];
  /** The single selection, or the first one in `multiple` mode. */
  first: CascadeSelectNode<T> | null;
  /** Ancestor chain of `first`. */
  firstPath: CascadeSelectNode<T>[];
  count: number;
  isEmpty: boolean;
  multiple: boolean;
  remove: (value: string) => void;
  clear: () => void;
}

/** Headless access to the selection, for a trigger that is not
 * `CascadeSelectValue`. Pass the payload explicitly to get `node.data` typed. */
export function useCascadeSelectSelection<T = unknown>(): CascadeSelectSelection<T> {
  const { multiple, setSelection } = useCascadeSelectActions<T>();
  const { index, selectedValues } = useCascadeSelectState<T>();

  return React.useMemo(() => {
    const selected = selectedValues
      .map((value) => index.byValue.get(value))
      .filter(Boolean) as CascadeSelectNode<T>[];
    const paths = selectedValues.map((value) => getCascadeSelectPath(index, value));

    return {
      selected,
      paths,
      first: selected[0] ?? null,
      firstPath: paths[0] ?? [],
      count: selectedValues.length,
      isEmpty: selectedValues.length === 0,
      multiple,
      remove: (value: string) => setSelection(selectedValues.filter((entry) => entry !== value)),
      // Explicit reason: emptying on purpose is not "deselect the last node".
      clear: () => setSelection([], "clear"),
    };
  }, [index, selectedValues, multiple, setSelection]);
}

/**
 * Why the navigation path changed.
 * - `"drill"`: a branch was entered (row press, level arrow, search hit).
 * - `"back"`: one level up (back control, Backspace on an empty query).
 * - `"breadcrumb"`: a jump to an exact depth in the trail.
 * - `"reveal"`: the reopen navigated to the level holding the selection.
 * - `"external"`: `setPath` called from outside the primitive's own flows.
 */
export type CascadeSelectPathChangeReason = "drill" | "back" | "breadcrumb" | "reveal" | "external";

/** Everything independent of the selection mode; the rest is on the two arms. */
export interface CascadeSelectBaseProps<T = unknown> {
  /** Nested tree, or a flat list when `getParent` is supplied. */
  items: CascadeSelectNode<T>[];
  /** Opt in to flat adjacency input by returning each node's parent value. */
  getParent?: (node: CascadeSelectNode<T>) => string | null | undefined;

  /**
   * Fetches one level on demand; `node` is `null` for the root, and only
   * `{ value, label: value }` for a level on screen whose node has not loaded
   * (a deep link, or a page-loaded level after a `loadKey` change). Return an
   * array, or a `CascadeSelectLoadResult` when the level pages. Pages cache apart
   * from `items`; mark unfetched branches `hasChildren` or they read as leaves.
   */
  getChildren?: CascadeSelectGetChildren<T>;
  /**
   * Server-side search, debounced by `searchDebounce`; replaces the local scan
   * while the query is set. Results are detached: resolvable by value, in no
   * level. Ignored in `mode="tree"`, where a hit belongs to no visible branch.
   */
  onSearch?: CascadeSelectOnSearch<T>;
  /** Milliseconds of quiet before `onSearch` fires. */
  searchDebounce?: number;
  /**
   * Resolves a value the loader has never seen into its ancestor chain, root
   * first, so the trigger can path a server-supplied selection. Runs with the
   * popup closed too. Does NOT mark those levels loaded: opening one still
   * fetches, and lists the node after its rows while it has pages left.
   */
  resolveValue?: CascadeSelectResolveValue<T>;
  /** Cache key. Changing it drops every page and aborts anything in flight. */
  loadKey?: unknown;
  /** Prefetch a highlighted branch's children after a pause. Off by default. */
  prefetch?: boolean;
  /**
   * Called when a load fails. `context.parent` is the level (`null` for root);
   * `context.reason` is `"level"`, `"more"`, `"retry"`, `"prefetch"`,
   * `"search"` or `"resolve"`. Never for an aborted or superseded request.
   */
  onLoadError?: (error: unknown, context: { parent: string | null; reason: string }) => void;

  /** Which nodes may be committed. Defaults to leaves only. */
  selectable?: CascadeSelectSelectable<T>;

  /**
   * Whether the built-in SINGLE-SELECT check is drawn. Defaults to true.
   * `false` also gives back the inline-end gutter every style reserves for it;
   * `data-selected` and `aria-selected` stay. A no-op under `multiple`, where
   * the checkbox is the selection CONTROL rather than a decoration.
   */
  indicator?: boolean;

  /**
   * Footer ACTIONS: commands pinned below the list, never rows in it, and never
   * touching the data tree. A childless `<CascadeSelectFooter />` draws these; an
   * action with `items` opens a side-anchored flyout rather than firing.
   */
  actions?: CascadeSelectActionItem[];

  /**
   * Parent/child cascading. Multi-select only, off by default, and it needs
   * committable branches (`selectable="any"` or a predicate). A commit selects
   * or deselects every SELECTABLE node in the KNOWN subtree (loaded, or on a
   * resolved chain) and reconciles ancestors. KNOWN is the semantic, not a
   * hedge: a commit must not fan out into a request per level, so children
   * arriving later arrive unchecked.
   */
  cascade?: boolean;

  mode?: CascadeSelectMode;

  /** How a branch opens from the pointer in columns mode's ACTIVE column.
   * `"click"` is the default, and neither value ever commits a selection. */
  expandTrigger?: "click" | "hover";

  path?: string[];
  defaultPath?: string[];
  /** The second argument says WHY. An existing `(path) => void` still works. */
  onPathChange?: (path: string[], details: { reason: CascadeSelectPathChangeReason }) => void;

  expanded?: string[];
  defaultExpanded?: string[];
  onExpandedChange?: (expanded: string[]) => void;

  open?: boolean;
  defaultOpen?: boolean;

  onOpenChange?: (open: boolean, details: { reason: string }) => void;

  /**
   * Whether a SINGLE-SELECT leaf commit closes the popup. Defaults to true.
   * `false` is for a compare-and-repick flow; Escape, outside press and the
   * trigger still close. Ignored under `multiple`, which never closes.
   */
  closeOnSelect?: boolean;

  inputValue?: string;
  defaultInputValue?: string;
  onInputValueChange?: (value: string) => void;

  /**
   * `"level"` (default) filters the level on screen, `"deep"` also searches
   * below it, `"global"` searches the whole tree from any level.
   */
  searchScope?: CascadeSelectSearchScope;
  /** Custom matcher, replacing label + keywords substring matching. */
  filter?: (node: CascadeSelectNode<T>, normalizedQuery: string) => boolean;

  /** On open, navigate to the level holding the selection. Default true.
   * Not in `mode="tree"`, which has no levels to navigate. */
  revealSelected?: boolean;

  maxHeight?: number | string;

  /**
   * Window the rendered rows. `undefined` decides per level from
   * `virtualizeThreshold`; `true`/`false` force it. Also opt-in at the markup
   * level, so the base install pulls in no virtualization library.
   */
  virtualize?: boolean;
  /** Row count at which windowing turns itself on. */
  virtualizeThreshold?: number;
  /** Row height handed to the virtualizer before a row has been measured. */
  estimateRowSize?: number;
  /** Rows rendered beyond each edge of the viewport. */
  overscan?: number;

  locale?: string;
  labels?: Partial<CascadeSelectLabels>;
  /** Replaces the entire row, affordances included. */
  renderItem?: (node: CascadeSelectNode<T>, state: CascadeSelectItemState<T>) => React.ReactNode;
  /** Replaces only the label block; icon, count, chevron and check stay. */
  renderLabel?: (node: CascadeSelectNode<T>, state: CascadeSelectItemState<T>) => React.ReactNode;

  disabled?: boolean;
  /** Native form field name. Submits the selected value(s). */
  name?: string;
  /** Id of the owning form, for a cascade-select rendered outside it. */
  form?: string;
  /** Id of the control. Pairs the field with a `<label htmlFor>`. */
  id?: string;
  /** Marks the field required for native form validation. */
  required?: boolean;
  /** The value can be read and submitted, but not changed. */
  readOnly?: boolean;
  /** Marks the field invalid: `aria-invalid` and `data-invalid` on the trigger,
   * the chips and the input, which every style's error treatment reads. */
  invalid?: boolean;

  inputRef?: React.Ref<HTMLInputElement>;
  /** Renders without a floating popup, for an embedded `CascadeSelectPanel`. */
  inline?: boolean;

  children?: React.ReactNode;
}

export interface CascadeSelectSingleProps<T = unknown> extends CascadeSelectBaseProps<T> {
  multiple?: false;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string, details: CascadeSelectChangeDetails<T>) => void;
  /** `never` so passing it is a compile error, not a silent no-op. */
  max?: never;
}

/** Multi-select props. Enables checkbox rows and chip display. */
export interface CascadeSelectMultipleProps<T = unknown> extends CascadeSelectBaseProps<T> {
  multiple: true;
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (value: string[], details: CascadeSelectChangeDetails<T>) => void;
  /** Cap on selections. Further picks are refused, the existing ones survive. */
  max?: number;
}

/** `multiple` discriminates: `value`, `onValueChange` and `max` narrow with it. */
export type CascadeSelectProps<T = unknown> =
  | CascadeSelectSingleProps<T>
  | CascadeSelectMultipleProps<T>;

/** Normalizes to an array. `""` is "no selection", not a node: it is the
 * uncontrolled default, and resolving it would render a blank chip. */
function toArray(value: string | string[] | undefined): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) return value.filter((entry) => entry !== "");
  return value === "" ? [] : [value];
}

interface CascadeSelectDevOptions<T> {
  items: CascadeSelectNode<T>[];
  getParent?: (node: CascadeSelectNode<T>) => string | null | undefined;
  mode: CascadeSelectMode;
  multiple: boolean;
  cascade: boolean;
  indicator: boolean;
  selectable: CascadeSelectSelectable<T>;
  searchScope: CascadeSelectSearchScope;
  max: number | undefined;
  value: string | string[] | undefined;
  defaultValue: string | string[] | undefined;
  hasExpanded: boolean;
  hasPath: boolean;
  hasOnSearch: boolean;
}

/** Misconfigurations that are SILENT by design. Once each, never in prod. */
function useCascadeSelectDevWarnings<T>(options: CascadeSelectDevOptions<T>) {
  const {
    items,
    getParent,
    mode,
    multiple,
    cascade,
    indicator,
    selectable,
    searchScope,
    max,
    value,
    defaultValue,
    hasExpanded,
    hasPath,
    hasOnSearch,
  } = options;

  // O(n) over the raw input, so the memo is skipped outright in production.
  const issues = React.useMemo(
    () => (!cascadeSelectDevelopment ? null : findCascadeSelectDataIssues(items, getParent)),
    [items, getParent],
  );

  React.useEffect(() => {
    if (!cascadeSelectDevelopment) return;

    for (const duplicate of issues?.duplicates ?? []) {
      warnCascadeSelectOnce(
        `duplicate-value:${duplicate}`,
        `Duplicate node value ${JSON.stringify(duplicate)}. \`value\` is the selection key, so only the first occurrence is indexed and the rest never render.`,
      );
    }

    for (const cycle of issues?.cycles ?? []) {
      warnCascadeSelectOnce(
        `cycle:${cycle}`,
        `\`getParent\` puts ${JSON.stringify(cycle)} on a cycle. The depth walk is cycle-guarded so nothing hangs, but every depth on that chain is clamped rather than derived.`,
      );
    }
  }, [issues]);

  React.useEffect(() => {
    if (!cascadeSelectDevelopment) return;

    for (const [prop, current] of [
      ["value", value],
      ["defaultValue", defaultValue],
    ] as const) {
      if (current == null) continue;
      if (multiple && !Array.isArray(current)) {
        warnCascadeSelectOnce(
          `value-shape:multiple:${prop}`,
          `\`multiple\` is set but \`${prop}\` is a string. Multi-select reads and writes a \`string[]\`; a string is treated as no selection at all.`,
        );
      } else if (!multiple && Array.isArray(current)) {
        warnCascadeSelectOnce(
          `value-shape:single:${prop}`,
          `\`${prop}\` is an array but \`multiple\` is not set. Single-select reads and writes a \`string\`; only the first entry would survive a commit.`,
        );
      }
    }

    if (cascade && !multiple) {
      warnCascadeSelectOnce(
        "cascade-without-multiple",
        "`cascade` does nothing without `multiple`: a single selection has no subtree to propagate over.",
      );
    }

    if (cascade && selectable === "leaf") {
      warnCascadeSelectOnce(
        "cascade-with-leaf-selectable",
        '`cascade` does nothing while `selectable="leaf"`: no branch can be committed, so no commit ever has a subtree under it. Pass `selectable="any"` or a predicate that accepts branches.',
      );
    }

    if (!indicator && multiple) {
      warnCascadeSelectOnce(
        "indicator-false-with-multiple",
        "`indicator={false}` does nothing with `multiple`: the checkbox is the selection control rather than a decoration, so it and its gutter stay. Mark selection your own way from `data-selected` on the row, and drop the prop.",
      );
    }

    if (max != null && !multiple) {
      warnCascadeSelectOnce(
        "max-without-multiple",
        "`max` does nothing without `multiple`: there is only ever one selection to cap.",
      );
    }

    if (hasExpanded && mode !== "tree") {
      warnCascadeSelectOnce(
        `expanded-outside-tree:${mode}`,
        `\`expanded\` only does something in \`mode="tree"\`, and this cascade-select is in \`mode="${mode}"\`. Drill and columns navigate with \`path\`.`,
      );
    }

    if (hasPath && mode === "tree") {
      warnCascadeSelectOnce(
        "path-in-tree",
        '`path` does nothing in `mode="tree"`: branches expand in place rather than replacing the level. Use `expanded`.',
      );
    }

    if (searchScope === "deep" && mode === "tree") {
      warnCascadeSelectOnce(
        "deep-search-in-tree",
        '`searchScope="deep"` does nothing in `mode="tree"`: a tree query already matches at any depth and auto-expands the ancestors of every hit.',
      );
    }

    if (searchScope === "global" && mode === "tree") {
      warnCascadeSelectOnce(
        "global-search-in-tree",
        '`searchScope="global"` does nothing in `mode="tree"`: a tree query already searches the whole tree and auto-expands the ancestors of every hit.',
      );
    }

    if (hasOnSearch && mode === "tree") {
      warnCascadeSelectOnce(
        "onsearch-in-tree",
        '`onSearch` does nothing in `mode="tree"`: a tree query filters the loaded tree in place, and a server hit belongs to no visible branch, so its results would never render. The request is not fired. Filter the tree locally, or use drill or columns for server search.',
      );
    }
  }, [
    mode,
    multiple,
    cascade,
    indicator,
    selectable,
    searchScope,
    max,
    value,
    defaultValue,
    hasExpanded,
    hasPath,
    hasOnSearch,
  ]);
}

/** What the `[]`-dep callbacks would otherwise close over. One ref, one
 * effect, so "the last committed render" is defined in exactly one place. */
interface CascadeSelectLatest<T> {
  index: CascadeSelectIndex<T>;
  state: CascadeSelectStateContextValue<T>;
  mode: CascadeSelectMode;
  multiple: boolean;
  cascade: boolean;
  max: number | undefined;
  labels: CascadeSelectLabels;
  closeOnSelect: boolean;
  selectedValues: string[];
  deepResults: CascadeSelectNode<T>[] | null;
  onValueChange:
    | ((value: string | string[], details: CascadeSelectChangeDetails<T>) => void)
    | undefined;
  resolveNode: (value: string) => CascadeSelectNode<T>;
  isSelectable: (node: CascadeSelectNode<T>) => boolean;
  needsChildren: (node: CascadeSelectNode<T>) => boolean;
  expanded: ReadonlySet<string>;
}

/** A navigation waiting on a fetch. The `kind`s differ: a drill appends, a
 * columns press replaces the trail from `depth`, a search hit swaps in its own
 * `trail`, a tree press expands. */
type CascadeSelectPendingNavigation =
  | {
      value: string;
      kind: "push" | "at" | "expand";
      /** `kind: "at"` only. The depth the pressed row belongs to. */
      depth: number;
    }
  | {
      value: string;
      kind: "trail";
      /** The hit's ancestor chain, root first, the hit itself last. */
      trail: string[];
    };

/** No default on `T`: inferred from `items`, so `node.data` arrives typed. */
function CascadeSelect<T>({
  items,
  getParent,
  getChildren,
  onSearch,
  searchDebounce,
  resolveValue,
  loadKey,
  prefetch,
  onLoadError,
  value: valueProp,
  defaultValue,
  onValueChange: onValueChangeProp,
  multiple = false,
  selectable = "leaf",
  indicator = true,
  actions,
  cascade = false,
  max,
  mode = "drill",
  expandTrigger,
  path: pathProp,
  defaultPath,
  onPathChange,
  expanded: expandedProp,
  defaultExpanded,
  onExpandedChange,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  closeOnSelect = true,
  inputValue: inputValueProp,
  defaultInputValue = "",
  onInputValueChange,
  searchScope = "level",
  filter,
  revealSelected = true,
  maxHeight,
  virtualize,
  virtualizeThreshold = 100,
  estimateRowSize = 32,
  overscan = 8,
  locale,
  labels: labelsProp,
  renderItem,
  renderLabel,
  disabled,
  name,
  form,
  id,
  required,
  readOnly,
  invalid,
  inputRef,
  inline,
  children,
}: CascadeSelectProps<T>) {
  const baseIndex = React.useMemo(
    () => buildCascadeSelectIndex(items, getParent),
    // `getParent` is stable by design: an inline accessor must not rebuild a
    // 50k-node index.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items],
  );

  const baseId = React.useId();
  const [triggerElement, setTriggerElement] = React.useState<HTMLButtonElement | null>(null);
  const [controller] = React.useState(() =>
    ComboboxPrimitive.createComboboxController<CascadeSelectNode<T>, boolean>(),
  );
  const activeLocale = useUiLocale(locale);

  // Shallow-stabilized first: an inline `labels` would republish the context.
  const stableLabelsProp = useShallowStable(labelsProp, shallowEqualRecords);

  const labels = React.useMemo(
    () => resolveCascadeSelectLabels(activeLocale, stableLabelsProp),
    [activeLocale, stableLabelsProp],
  );

  useCascadeSelectDevWarnings({
    items,
    getParent,
    mode,
    multiple,
    cascade,
    indicator,
    selectable,
    searchScope,
    max,
    value: valueProp,
    defaultValue,
    hasExpanded:
      expandedProp !== undefined || defaultExpanded !== undefined || onExpandedChange !== undefined,
    hasPath: pathProp !== undefined || defaultPath !== undefined || onPathChange !== undefined,
    hasOnSearch: onSearch !== undefined,
  });

  // Public props are discriminated, internals are not: one assertion.
  const onValueChange = onValueChangeProp as
    | ((value: string | string[], details: CascadeSelectChangeDetails<T>) => void)
    | undefined;

  // No `onChange`: `onValueChange` takes a second argument, so `emitSelection`
  // invokes it rather than the state hook, which only knows the value.
  const [value, setValue] = useControllable<string | string[]>(
    valueProp,
    defaultValue ?? (multiple ? [] : ""),
    undefined,
    "value",
  );
  // Why the current path (or open) change is happening. Refs, not arguments:
  // `useControllable` only passes a value, and its onChange runs synchronously
  // inside the setter, so a ref written just before is exact. The path ref
  // resets to `"external"`, which is what the consumer's `setPath` reports.
  const pathReasonRef = React.useRef<CascadeSelectPathChangeReason>("external");
  const openReasonRef = React.useRef<string>("none");

  const [path, setPath] = useControllable<string[]>(
    pathProp,
    defaultPath ?? [],
    (next) => onPathChange?.(next, { reason: pathReasonRef.current }),
    "path",
  );
  const [expandedList, setExpandedList] = useControllable<string[]>(
    expandedProp,
    defaultExpanded ?? [],
    onExpandedChange,
    "expanded",
  );
  const [open, setOpen] = useControllable<boolean>(
    openProp,
    defaultOpen,
    (next) => onOpenChange?.(next, { reason: openReasonRef.current }),
    "open",
  );

  /** The internal `setPath`: names its reason, then hands back to "external". */
  const setPathWithReason = React.useCallback(
    (next: string[] | ((prev: string[]) => string[]), reason: CascadeSelectPathChangeReason) => {
      pathReasonRef.current = reason;
      try {
        setPath(next);
      } finally {
        pathReasonRef.current = "external";
      }
    },
    [setPath],
  );
  const [query, setQuery] = useControllable<string>(
    inputValueProp,
    defaultInputValue,
    onInputValueChange,
    "inputValue",
  );

  const expanded = React.useMemo(() => new Set(expandedList), [expandedList]);
  const selectedValues = React.useMemo(() => toArray(value), [value]);

  // On-screen levels, so the ones worth fetching. Columns shows the whole
  // trail at once, which is why the loader is per-level, not one flag.
  const levels = React.useMemo(() => {
    if (mode === "tree") return [CASCADE_SELECT_ROOT_KEY, ...expandedList];
    if (mode === "columns") return [CASCADE_SELECT_ROOT_KEY, ...path];
    return [path.at(-1) ?? CASCADE_SELECT_ROOT_KEY];
  }, [mode, path, expandedList]);

  // A SIBLING of the index build, never a step inside it: the build stays pure
  // in `items`, the loader owns the pages, the merge is pure in both, and that
  // is what makes loaded data survive an `items` change.
  const loader = useCascadeSelectLoader<T>({
    base: baseIndex,
    getChildren,
    // Gated, not merely unrendered: a tree hit belongs to no visible branch.
    onSearch: mode === "tree" ? undefined : onSearch,
    resolveValue,
    searchDebounce,
    loadKey,
    prefetch,
    onLoadError,
    // An inline cascade-select is never "open", but its panel is live.
    enabled: open || !!inline,
    query,
    levels,
    path: searchScope === "global" ? GLOBAL_SEARCH_PATH : path,
    values: selectedValues,
  });

  const loadStates = loader.states;
  const { active: hasLoader, loadMore, retryLevel, retrySearch, prefetchNode } = loader;

  // Destructured here, not at the actions memo, because `navigate` sits above
  // it. All three are `[]`-dep inside the loader, so identity is stable.
  const { ensureLevel, retryLevel: retryLoaderLevel, invalidateLevel } = loader;

  /**
   * Whether pressing this branch has to FETCH first: in flight, failed, or
   * never asked. `baseIndex`, as `ensureLevel` asks it: the two must agree or a
   * press parks a navigation nothing will ever settle.
   */
  const needsChildren = React.useCallback(
    (node: CascadeSelectNode<T>) => {
      if (!loader.active) return false;
      const state = loadStates.get(node.value);
      if (state) return state.loading || state.error;
      return !baseIndex.childrenOf.has(node.value);
    },
    [loader.active, loadStates, baseIndex],
  );

  // Levels with pages left, the only ones a resolved chain node is listed in.
  // A string first, so a loading flip that leaves `hasMore` alone keeps the
  // set, and the index, as they were.
  const pagingKey = JSON.stringify(
    Array.from(loadStates)
      .filter(([, state]) => state.hasMore)
      .map(([key]) => key),
  );
  const paging = React.useMemo(
    () => new Set<string>(JSON.parse(pagingKey) as string[]),
    [pagingKey],
  );

  // Keyed on the maps the merge reads, NOT the store: `withLoadState`
  // returns a fresh store over the SAME maps, so keying on it rebuilt the
  // whole index on every loading flip that changed no data.
  const { pages, detached, links } = loader.store;
  const index = React.useMemo(
    () => mergeCascadeSelectIndex(baseIndex, pages, detached, links, paging),
    [baseIndex, pages, detached, links, paging],
  );

  /** Whether a level needs the paging pseudo-row. A never-fetched level gets
   * nothing; that is the empty state's job. Tree has no per-level empty state,
   * so there the row is also the branch's loading and error surface. */
  const needsMoreRow = React.useCallback(
    (key: string, childCount: number) => {
      const state = loadStates.get(key);
      if (!state) return false;
      if (childCount > 0) return state.hasMore || state.loading || state.error;
      return mode === "tree" && (state.loading || state.error);
    },
    [loadStates, mode],
  );

  // Keep selected labels available after a remote page leaves the index.
  const [labelCache, setLabelCache] = React.useState<ReadonlyMap<string, CascadeSelectNode<T>>>(
    () => new Map(),
  );
  const selectedNodes = selectedValues.flatMap((value) => {
    const node = index.byValue.get(value);
    return node && labelCache.get(value) !== node ? [node] : [];
  });
  if (selectedNodes.length > 0) {
    const updated = new Map(labelCache);
    for (const node of selectedNodes) updated.set(node.value, node);
    setLabelCache(updated);
  }

  const resolveNode = React.useCallback(
    (nodeValue: string): CascadeSelectNode<T> =>
      index.byValue.get(nodeValue) ??
      labelCache.get(nodeValue) ?? {
        value: nodeValue,
        label: nodeValue,
      },
    [index, labelCache],
  );

  const currentParentValue = path.length ? path[path.length - 1] : null;
  const currentParent = currentParentValue ? (index.byValue.get(currentParentValue) ?? null) : null;

  const currentLevelKey = currentParentValue ?? CASCADE_SELECT_ROOT_KEY;

  const isDeepSearching =
    (searchScope === "deep" || searchScope === "global") &&
    query.trim().length > 0 &&
    mode !== "tree";
  // Global is the same scan from the root, whatever level is on screen.
  const deepSearchWithin = searchScope === "global" ? null : currentParentValue;

  const localDeepResults = React.useMemo(() => {
    if (!isDeepSearching) return null;
    return searchCascadeSelectDeep(index, query, {
      within: deepSearchWithin,
      matches: filter,
    });
  }, [isDeepSearching, index, query, deepSearchWithin, filter]);

  // Server search wins over the local scan, or each hit shows up twice.
  const deepResults = loader.searchResults ?? localDeepResults;

  const levelItems = React.useMemo(() => {
    const level = getCascadeSelectChildren(index, currentParentValue);
    return filterCascadeSelectLevel(level, query, filter);
  }, [index, currentParentValue, query, filter]);

  const levelRendered = React.useMemo(() => {
    if (deepResults) return deepResults;
    if (!needsMoreRow(currentLevelKey, levelItems.length)) return levelItems;
    return withCascadeSelectMoreRow(
      levelItems,
      createCascadeSelectMoreNode<T>(currentLevelKey, levelItems.length),
      index.pinned,
    );
  }, [deepResults, levelItems, currentLevelKey, needsMoreRow, index.pinned]);

  const columns = React.useMemo<CascadeSelectColumn<T>[]>(() => {
    if (mode !== "columns") return [];
    const trail: CascadeSelectColumn<T>[] = [];
    for (let depth = 0; depth <= path.length; depth += 1) {
      const parentValue = depth === 0 ? null : path[depth - 1];
      const parent = parentValue ? (index.byValue.get(parentValue) ?? null) : null;
      const isActive = depth === path.length;
      let columnItems: CascadeSelectNode<T>[];
      if (isActive) {
        columnItems = levelRendered;
      } else {
        // A trail column pages on its own, without losing the columns right of it.
        const key = parentValue ?? CASCADE_SELECT_ROOT_KEY;
        const children = getCascadeSelectChildren(index, parentValue);
        columnItems = needsMoreRow(key, children.length)
          ? withCascadeSelectMoreRow(
              children,
              createCascadeSelectMoreNode<T>(key, children.length),
              index.pinned,
            )
          : children;
      }
      trail.push({
        parent,
        depth,
        activeValue: path[depth] ?? null,
        active: isActive,
        // Only the active column is filtered: a query narrows what you type
        // into, never the trail behind it.
        items: columnItems,
      });
    }
    return trail;
  }, [mode, path, index, levelRendered, needsMoreRow]);

  // Tree level keys needing a paging pseudo-row. With no per-level empty
  // state, this is also where a still-loading branch says so.
  const treeSentinels = React.useMemo(() => {
    if (mode !== "tree") return undefined;
    const keys = new Set<string>();
    const consider = (key: string) => {
      if (needsMoreRow(key, index.childrenOf.get(key)?.length ?? 0)) {
        keys.add(key);
      }
    };
    consider(CASCADE_SELECT_ROOT_KEY);
    for (const value of expanded) consider(value);
    return keys.size ? keys : undefined;
  }, [mode, index, expanded, needsMoreRow]);

  const treeRows = React.useMemo<CascadeSelectFlatNode<T>[]>(() => {
    if (mode !== "tree") return [];
    const rows = flattenCascadeSelectTree(index, expanded, treeSentinels);
    // Same normalizer as the level filter, so the two cannot disagree.
    const normalized = normalizeCascadeSelectQuery(query);
    if (!normalized) return rows;
    // Matches every node, not just visible rows, and keeps the ancestors, or a
    // hit inside a collapsed branch disappears. Same matcher as every other
    // path, so keyword-only hits do not vanish in tree mode alone.
    const keep = new Set<string>();
    // Only a hit some level shows: a resolved node no loaded level lists kept
    // its ancestors expanded over nothing, while the status said no results.
    const listed = getCascadeSelectListedValues(index);
    for (const node of index.all) {
      if (!listed.has(node.value)) continue;
      if (!(filter ? filter(node, normalized) : matchesCascadeSelectQuery(node, normalized))) {
        continue;
      }
      for (const ancestor of getCascadeSelectPath(index, node.value)) {
        keep.add(ancestor.value);
      }
    }
    // No sentinels while filtering: that page would not have the query applied.
    return flattenCascadeSelectTree(index, new Set([...expanded, ...keep])).filter((row) =>
      keep.has(row.node.value),
    );
  }, [mode, index, expanded, treeSentinels, query, filter]);

  // All layouts share one list for selection and keyboard highlighting.
  const renderedItems = React.useMemo(
    () => (mode === "tree" ? treeRows.map((row) => row.node) : levelRendered),
    [mode, treeRows, levelRendered],
  );

  const levelKey = currentParentValue ?? "";
  const resetHighlight = React.useCallback(() => {
    controller.highlight(null);
  }, [controller]);

  React.useLayoutEffect(() => resetHighlight(), [levelKey, resetHighlight]);

  // A COUNT: columns mounts one per column, and StrictMode remounts effects.
  const [virtualRenderers, setVirtualRenderers] = React.useState(0);

  const registerVirtualRenderer = React.useCallback(() => {
    setVirtualRenderers((count) => count + 1);
    return () => setVirtualRenderers((count) => Math.max(0, count - 1));
  }, []);

  const hasVirtualRenderer = virtualRenderers > 0;
  const wantsVirtual = virtualize ?? renderedItems.length >= virtualizeThreshold;

  // LATCHED per level: otherwise a query narrowing a 5,000 row level past the
  // threshold tears the virtualizer down and rebuilds it on backspace, losing
  // every measurement. State, not a ref, like `swap`.
  const [virtualLatch, setVirtualLatch] = React.useState({
    key: levelKey,
    on: false,
  });

  const virtualized =
    hasVirtualRenderer &&
    (virtualLatch.key === levelKey ? virtualLatch.on || wantsVirtual : wantsVirtual);

  if (!hasVirtualRenderer) {
    // Nothing is windowing, so nothing may stay latched.
    if (virtualLatch.on || virtualLatch.key !== levelKey) {
      setVirtualLatch({ key: levelKey, on: false });
    }
  } else if (virtualLatch.key !== levelKey) {
    setVirtualLatch({ key: levelKey, on: virtualized });
  } else if (virtualized && !virtualLatch.on) {
    setVirtualLatch({ key: levelKey, on: true });
  }

  React.useEffect(() => {
    if (!cascadeSelectDevelopment) return undefined;
    if ((!open && !inline) || virtualize !== true || hasVirtualRenderer) return undefined;
    // Deferred a tick: the renderer registers from a layout effect, so a
    // synchronous check would report every correctly wired cascade-select.
    const timeout = setTimeout(() => {
      console.error(
        "[CascadeSelect] `virtualize` is true but no windowing renderer is mounted. " +
          "Render <CascadeSelectVirtualItems /> inside <CascadeSelectList>, or " +
          "<CascadeSelectVirtualColumn /> through the <CascadeSelectColumns> slot.",
      );
    }, 0);
    return () => clearTimeout(timeout);
  }, [open, inline, virtualize, hasVirtualRenderer]);

  /** One signal per navigation, feeding the live region, bumped EXACTLY once
   * per action. `seq` alternates the invisible marker so two identical
   * announcements are still two mutations; `toggled` names the tree branch. */
  const [announceSignal, setAnnounceSignal] = React.useState<{
    seq: number;
    toggled: string | null;
    /** A one-off verbatim message: a `max` refusal, a cascade fan-out. STATE,
     * so an unrelated render cannot clear it mid-read. */
    notice: string | null;
  }>({ seq: 0, toggled: null, notice: null });

  const bumpAnnouncement = React.useCallback((toggled: string | null) => {
    setAnnounceSignal((prev) => ({ seq: prev.seq + 1, toggled, notice: null }));
  }, []);

  /** Speaks for interactions that change nothing on screen: a refusal returns
   * before any state moves, a cascade sweep is invisible from the row pressed.
   * The seq bump keeps two identical refusals two mutations. */
  const announceNotice = React.useCallback((notice: string) => {
    setAnnounceSignal((prev) => ({ seq: prev.seq + 1, toggled: null, notice }));
  }, []);

  /**
   * The navigation a press asked for and a fetch has not answered yet. Load
   * BEFORE you move: drilling in first threw away the list the user was
   * reading and, on failure, stranded them on an error screen for a level they
   * had never seen. Holding here keeps the old rows and puts the progress on
   * the pressed row, whose chevron `CascadeSelectItem` swaps for a spinner.
   */
  const [pendingNavigation, setPendingNavigation] =
    React.useState<CascadeSelectPendingNavigation | null>(null);

  /** Asks for a branch's children and parks the navigation until they land.
   * BOTH entry points are called unconditionally: `retryLevel` no-ops unless
   * the level errored, `ensureLevel` no-ops if it has state, so a repeat press
   * is free and the readiness decision stays inside the loader. */
  const requestChildren = React.useCallback(
    (node: CascadeSelectNode<T>, pending: CascadeSelectPendingNavigation) => {
      setPendingNavigation(pending);
      retryLoaderLevel(node.value);
      ensureLevel(node.value, "level");
      // Otherwise the panel is silent from the press until the level swaps.
      bumpAnnouncement(null);
    },
    [retryLoaderLevel, ensureLevel, bumpAnnouncement],
  );

  const pushLevel = React.useCallback(
    (nodeValue: string) => {
      setPathWithReason((prev) => [...prev, nodeValue], "drill");
      setQuery("");
      bumpAnnouncement(null);
    },
    [setPathWithReason, setQuery, bumpAnnouncement],
  );

  const popLevel = React.useCallback(() => {
    setPathWithReason((prev) => (prev.length ? prev.slice(0, -1) : prev), "back");
    setQuery("");
    // Going BACK abandons a held navigation, or an in-flight branch drills in
    // the moment it lands, long after the user moved on.
    setPendingNavigation(null);
    bumpAnnouncement(null);
  }, [setPathWithReason, setQuery, bumpAnnouncement]);

  const goToDepth = React.useCallback(
    (depth: number) => {
      setPathWithReason((prev) => prev.slice(0, Math.max(0, depth)), "breadcrumb");
      setQuery("");
      setPendingNavigation(null);
      bumpAnnouncement(null);
    },
    [setPathWithReason, setQuery, bumpAnnouncement],
  );

  const toggleExpanded = React.useCallback(
    (nodeValue: string) => {
      setExpandedList((prev) =>
        prev.includes(nodeValue) ? prev.filter((v) => v !== nodeValue) : [...prev, nodeValue],
      );
      bumpAnnouncement(nodeValue);
    },
    [setExpandedList, bumpAnnouncement],
  );

  const isBranch = React.useCallback(
    (node: CascadeSelectNode<T>) => isCascadeSelectBranch(index, node),
    [index],
  );

  const isSelectable = React.useCallback(
    (node: CascadeSelectNode<T>) => isCascadeSelectSelectable(index, node, selectable),
    [index, selectable],
  );

  const isDisabled = React.useCallback(
    (node: CascadeSelectNode<T>) => isCascadeSelectDisabled(index, node),
    [index],
  );

  // Whether a branch can be committed AT ALL here. `"leaf"` is the only
  // setting that answers no in advance; a predicate is opaque, so the check
  // gutter is reserved uniformly rather than per row.
  const branchesSelectable = selectable !== "leaf";

  // Open flyouts, by key. A ref, not state: `handleOpenChange` needs the
  // answer as of the Escape being handled, and opening a footer menu must not
  // re-render the root.
  const openFlyoutsRef = React.useRef<Set<string>>(new Set());

  const setFlyoutOpen = React.useCallback((key: string, open: boolean) => {
    if (open) openFlyoutsRef.current.add(key);
    else openFlyoutsRef.current.delete(key);
  }, []);

  const hasOpenFlyout = React.useCallback(() => openFlyoutsRef.current.size > 0, []);

  // Shallow-stabilized like `labels`: an inline array republished the context.
  const stableActions = useShallowStable(actions, shallowEqualItemLists);

  const resolvedActions = React.useMemo<CascadeSelectActionItem[]>(
    () => stableActions ?? EMPTY_ACTIONS,
    [stableActions],
  );

  // A Set, not an `includes` scan: `isSelected` runs once per rendered row.
  const selectedSet = React.useMemo(() => new Set(selectedValues), [selectedValues]);

  const isSelected = React.useCallback(
    (node: CascadeSelectNode<T>) => selectedSet.has(node.value),
    [selectedSet],
  );

  /** Selected-descendant counts, walked ONCE per selection change and never
   * stored, so the flat value array stays the only source of truth. The walk
   * is `selections x depth`, up from each selection rather than down from each
   * row, which keeps the count and `isIndeterminate` O(1). */
  const selectedDescendants = React.useMemo(
    () => getCascadeSelectSelectedDescendants(index, selectedValues),
    [index, selectedValues],
  );

  const selectedDescendantCount = React.useCallback(
    (node: CascadeSelectNode<T>) => selectedDescendants.get(node.value) ?? 0,
    [selectedDescendants],
  );

  // Partial selections read off the SAME map, so the dash and the number are
  // two readings of one traversal and cannot drift apart.
  const indeterminateSet = React.useMemo(() => {
    if (!cascade || !multiple) return null;
    return getCascadeSelectIndeterminateFrom(selectedDescendants, selectedValues);
  }, [cascade, multiple, selectedDescendants, selectedValues]);

  const isIndeterminate = React.useCallback(
    (node: CascadeSelectNode<T>) => indeterminateSet?.has(node.value) ?? false,
    [indeterminateSet],
  );

  const highlightedRef = React.useRef<CascadeSelectNode<T> | null>(null);
  const getHighlighted = React.useCallback(() => highlightedRef.current, []);

  // The same highlight as an external store, for the consumer that must
  // RE-RENDER on it. `useState`, not `useMemo`: React may drop a memo, and a
  // second store would silently orphan every subscriber.
  const [highlightStore] = React.useState<CascadeSelectHighlightStore>(
    createCascadeSelectHighlightStore,
  );

  const currentLoadState = React.useMemo<CascadeSelectLoadState | null>(
    () => loadStates.get(currentLevelKey) ?? null,
    [loadStates, currentLevelKey],
  );
  const searchLoadState = loader.searchState;

  /** What the query announcement COUNTS: matches, not rows, since the list
   * also carries a tree query's ancestor context and the Load-more row. Server
   * hits count as-is; re-judging them locally would drop what it matched on
   * data the client cannot see. */
  const announcedMatches = React.useMemo(() => {
    if (deepResults) return deepResults.length;
    const normalized = normalizeCascadeSelectQuery(query);
    if (!normalized) return 0;
    const matches = filter ?? matchesCascadeSelectQuery;
    return renderedItems.filter(
      (node) => !isCascadeSelectMoreNode(node) && matches(node, normalized),
    ).length;
  }, [deepResults, renderedItems, query, filter]);

  // Real rows only: a tree's first load renders its loading row, and counting
  // that one called the first fetch "Loading more".
  const hasRows = renderedItems.some((node) => !isCascadeSelectMoreNode(node));

  // The live-region text plus whether it may be DEFERRED; see
  // `ANNOUNCE_DEBOUNCE`. The committed string is state, set below.
  const announcementTarget = React.useMemo(() => {
    // An INLINE cascade-select is never "open", so `open` alone silenced its tree.
    if (!open && !inline) return { text: "", defer: false };

    const total = renderedItems.length;
    const marker = ANNOUNCE_MARKER.repeat(announceSignal.seq % 2);

    // A notice outranks everything below: it exists because nothing else on
    // screen changed. It rides the signal, so the next navigation replaces it.
    if (announceSignal.notice) {
      return { text: `${announceSignal.notice}${marker}`, defer: false };
    }

    // A tree toggle changes neither level nor query, so it rides the signal.
    const toggled =
      mode === "tree" && announceSignal.toggled
        ? (index.byValue.get(announceSignal.toggled) ?? null)
        : null;

    // Async states outrank everything below, or a fetching level announces "0
    // results" and contradicts itself. A HELD navigation outranks even those:
    // nothing on screen has moved yet, so "loading" is the only truth.
    const pendingState = pendingNavigation
      ? (loadStates.get(pendingNavigation.value) ?? null)
      : null;
    const levelState = query.trim() ? searchLoadState : currentLoadState;
    let text: string;
    let defer = false;
    if (pendingState?.error) {
      text = labels.error;
    } else if (pendingNavigation) {
      // Always the FIRST-page string: the rows on screen belong to the level
      // being left behind, so their count says nothing about this request.
      text = labels.loading;
    } else if (levelState?.error) {
      text = labels.error;
    } else if (levelState?.loading) {
      // With a query set the in-flight load IS the server search, and calling
      // that "Loading more" misreads what is being waited on.
      text = query.trim()
        ? labels.searchingAnnouncement
        : hasRows
          ? labels.loadingMore
          : labels.loading;
    } else if (query.trim()) {
      // An empty result set is the more useful thing to say than "0 results".
      text = announcedMatches === 0 ? labels.empty : labels.resultsAnnouncement(announcedMatches);
      // The ONE deferred branch: only a stream of keystrokes needs coalescing.
      defer = true;
    } else if (toggled) {
      text = expanded.has(toggled.value)
        ? labels.expandedAnnouncement(toggled.label, getCascadeSelectCount(index, toggled))
        : labels.collapsedAnnouncement(toggled.label);
    } else if (currentParent) {
      // `path.length + 1` matches tree mode's `aria-level`: the rows are
      // `currentParent`'s CHILDREN, one level below it.
      text = labels.levelAnnouncement(currentParent.label, path.length + 1, total);
    } else {
      // Returning to the root would otherwise announce nothing at all.
      text = labels.rootAnnouncement(total);
    }

    return { text: `${text}${marker}`, defer };
  }, [
    open,
    inline,
    mode,
    index,
    expanded,
    announceSignal,
    query,
    labels,
    renderedItems.length,
    hasRows,
    announcedMatches,
    currentParent,
    path.length,
    currentLoadState,
    searchLoadState,
    pendingNavigation,
    loadStates,
  ]);

  /** The COMMITTED announcement. Immediate texts commit during render (the
   * pattern `swap` uses), so an async settle announces in the very commit that
   * shows the rows. Only the deferred query count uses the timer below. */
  const [announced, setAnnounced] = React.useState(announcementTarget);

  if (!announcementTarget.defer && announced.text !== announcementTarget.text) {
    // Terminates: after the set the condition is false on the re-render.
    setAnnounced(announcementTarget);
  }

  React.useEffect(() => {
    if (!announcementTarget.defer) return undefined;
    const timer = setTimeout(() => setAnnounced(announcementTarget), ANNOUNCE_DEBOUNCE);
    return () => clearTimeout(timer);
  }, [announcementTarget]);

  const announcement = announced.text;

  // The volatile half: rebuilt by a keystroke, hence split from the actions.
  const stateValue = React.useMemo<CascadeSelectStateContextValue<T>>(
    () => ({
      index,
      path,
      expanded,
      query,
      currentParent,
      levelItems,
      deepResults,
      renderedItems,
      columns,
      treeRows,
      selectedValues,
      selectedDescendants,
      loadStates,
      searchState: searchLoadState,
      announcement,
    }),
    [
      index,
      path,
      expanded,
      query,
      currentParent,
      levelItems,
      deepResults,
      renderedItems,
      columns,
      treeRows,
      selectedValues,
      selectedDescendants,
      loadStates,
      searchLoadState,
      announcement,
    ],
  );

  /**
   * Latest committed props and derived state, WRITTEN IN AN EFFECT. That is
   * what keeps the callbacks below `[]`-dep and stable for the life of the
   * cascade-select; writing during render is unsafe under concurrent rendering. The
   * cost: a read sees the PREVIOUS commit until the effect runs, so ONLY event
   * handlers may read it. Anything used during render is memoised instead.
   */
  const latest = React.useRef<CascadeSelectLatest<T>>({
    index,
    state: stateValue,
    mode,
    multiple,
    cascade,
    max,
    labels,
    closeOnSelect,
    selectedValues,
    deepResults,
    onValueChange,
    resolveNode,
    isSelectable,
    needsChildren,
    expanded,
  });

  React.useEffect(() => {
    latest.current = {
      index,
      state: stateValue,
      mode,
      multiple,
      cascade,
      max,
      labels,
      closeOnSelect,
      selectedValues,
      deepResults,
      onValueChange,
      resolveNode,
      isSelectable,
      needsChildren,
      expanded,
    };
  });

  const getIndex = React.useCallback(() => latest.current.index, []);
  const getState = React.useCallback(() => latest.current.state, []);

  const goToLevelAt = React.useCallback(
    (nodeValue: string, depth: number) => {
      setPathWithReason((prev) => [...prev.slice(0, Math.max(0, depth)), nodeValue], "drill");
      setQuery("");
      bumpAnnouncement(null);
    },
    [setPathWithReason, setQuery, bumpAnnouncement],
  );

  const goToTrail = React.useCallback(
    (trail: string[]) => {
      // A global hit can BE the level on screen. Then nothing moved, so no path
      // change is reported, and no level swap clears the highlight the hit
      // list left at its index, where Enter would commit some other row.
      const { path: current } = latest.current.state;
      const stays =
        trail.length === current.length && trail.every((entry, i) => entry === current[i]);
      if (stays) resetHighlight();
      else setPathWithReason(trail, "drill");
      setQuery("");
      bumpAnnouncement(null);
    },
    [setPathWithReason, resetHighlight, setQuery, bumpAnnouncement],
  );

  const navigateAt = React.useCallback(
    (node: CascadeSelectNode<T>, depth: number) => {
      if (isCascadeSelectDisabled(latest.current.index, node)) return;
      if (latest.current.mode === "tree") {
        toggleExpanded(node.value);
        return;
      }
      if (latest.current.needsChildren(node)) {
        requestChildren(node, { value: node.value, kind: "at", depth });
        return;
      }
      goToLevelAt(node.value, depth);
    },
    [toggleExpanded, goToLevelAt, requestChildren],
  );

  const navigate = React.useCallback(
    (node: CascadeSelectNode<T>) => {
      const {
        mode: currentMode,
        deepResults: currentDeepResults,
        index: currentIndex,
        expanded: currentExpanded,
        needsChildren: pending,
      } = latest.current;

      // Every drill and expand passes here, from a search hit, a key or a hover
      // timer alike, so this is where a disabled subtree stays shut.
      if (isCascadeSelectDisabled(currentIndex, node)) return;

      if (currentMode === "tree") {
        // Collapsing never needs data. Opening waits WITHOUT expanding, so
        // the branch stays shut with a spinner rather than opening onto no rows.
        if (!currentExpanded.has(node.value) && pending(node)) {
          requestChildren(node, {
            value: node.value,
            kind: "expand",
            depth: 0,
          });
          return;
        }
        toggleExpanded(node.value);
        return;
      }

      // A search hit sits at any depth, and under a global search outside the
      // current path, so drilling in swaps in the hit's own trail. A held drill
      // carries it too: splicing the hit into the current path at its depth
      // kept the wrong ancestors for anything below a direct child.
      if (currentDeepResults) {
        const trail = getCascadeSelectPath(currentIndex, node.value).map((entry) => entry.value);
        if (pending(node)) {
          requestChildren(node, { value: node.value, kind: "trail", trail });
          return;
        }
        goToTrail(trail);
        return;
      }

      if (pending(node)) {
        requestChildren(node, { value: node.value, kind: "push", depth: 0 });
        return;
      }
      pushLevel(node.value);
    },
    [toggleExpanded, goToTrail, pushLevel, requestChildren],
  );

  /**
   * The other half of `requestChildren`: the fetch settled, so the held
   * navigation happens or is dropped. Reads the load STATE, not a promise:
   * only the loader knows a request was superseded, aborted or retried, and no
   * entry at all means it has not reached the store yet. On failure nothing
   * moves and the intent is KEPT, which is what makes the row's retry
   * affordance mean something; only `popLevel`, `goToDepth` and a close drop it.
   */
  React.useEffect(() => {
    if (!pendingNavigation) return;
    const state = loadStates.get(pendingNavigation.value);
    if (!state || state.loading || state.error) return;

    // oxlint-disable-next-line react/set-state-in-effect -- The loader settles the pending navigation after the user's request.
    setPendingNavigation(null);

    // Asked again against the index as it is NOW: a new `items` or a landed
    // page can disable the target while its fetch was in flight.
    const target = index.byValue.get(pendingNavigation.value);
    if (target && isDisabled(target)) return;

    if (pendingNavigation.kind === "expand") {
      toggleExpanded(pendingNavigation.value);
      return;
    }
    if (pendingNavigation.kind === "trail") {
      goToTrail(pendingNavigation.trail);
      return;
    }
    if (pendingNavigation.kind === "at") {
      goToLevelAt(pendingNavigation.value, pendingNavigation.depth);
      return;
    }
    pushLevel(pendingNavigation.value);
  }, [
    pendingNavigation,
    loadStates,
    index,
    isDisabled,
    toggleExpanded,
    goToTrail,
    goToLevelAt,
    pushLevel,
  ]);

  // A popup that closes mid-flight must not drill in when the answer arrives;
  // the loader aborts the request, this drops the intent.
  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- A controlled popup can be closed by its owner during a load.
    if (!open && !inline) setPendingNavigation(null);
  }, [open, inline]);

  // The one place the selection changes, so `onValueChange` reports the same
  // shape whatever caused it: a row press, drag-select, or the headless hooks.
  const emitSelection = React.useCallback(
    (
      nextValues: string[],
      node: CascadeSelectNode<T> | null,
      reason: CascadeSelectChangeReason,
    ) => {
      const {
        selectedValues: current,
        multiple: currentMultiple,
        onValueChange: emit,
        index: currentIndex,
        resolveNode: resolve,
      } = latest.current;

      // Nothing changed. The dedup lives here now, not in `useControllable`.
      const unchanged =
        nextValues.length === current.length &&
        nextValues.every((entry, i) => entry === current[i]);
      if (unchanged) return;

      const next = currentMultiple ? nextValues : (nextValues[0] ?? "");
      setValue(next);

      if (!emit) return;

      const chain = node ? getCascadeSelectPath(currentIndex, node.value) : [];
      emit(next, {
        node,
        // A node absent from `items` has no chain, so fall back to the node
        // rather than report an empty path for a change that had one.
        path: node ? (chain.length ? chain : [node]) : [],
        // `resolveNode`, not `index.byValue`: a selected value missing from
        // `items` must still come back rather than be dropped.
        nodes: nextValues.map(resolve),
        reason,
      });
    },
    [setValue],
  );

  const setSelection = React.useCallback(
    (values: string[], reason?: CascadeSelectChangeReason) => {
      const { selectedValues: current, resolveNode: resolve } = latest.current;
      const before = new Set(current);
      const after = new Set(values);
      const added = values.find((entry) => !before.has(entry));
      const removed = current.find((entry) => !after.has(entry));

      if (reason === "clear") {
        emitSelection(values, null, "clear");
        return;
      }
      if (added) {
        emitSelection(values, resolve(added), reason ?? "select");
        return;
      }
      if (removed) {
        emitSelection(values, resolve(removed), reason ?? "deselect");
        return;
      }
      // Same set: a no-op, but routed so an explicit `reason` still applies.
      emitSelection(values, null, reason ?? "select");
    },
    [emitSelection],
  );

  const commit = React.useCallback(
    (node: CascadeSelectNode<T>) => {
      if (disabled || readOnly) return;
      const {
        multiple: currentMultiple,
        cascade: currentCascade,
        selectedValues: current,
        max: currentMax,
        index: currentIndex,
        isSelectable: currentIsSelectable,
        labels: currentLabels,
        closeOnSelect: currentCloseOnSelect,
      } = latest.current;

      // Refuses a SELECT, never a removal: a disabled value set from outside
      // must stay removable, and a cascade chip's removal arrives here.
      const selecting = !currentMultiple || !current.includes(node.value);
      if (selecting && isCascadeSelectDisabled(currentIndex, node)) return;

      if (!currentMultiple) {
        emitSelection([node.value], node, "select");
        if (currentCloseOnSelect) {
          openReasonRef.current = "item-press";
          setOpen(false);
        } else {
          // The popup stays up, so clear the query the way a multiple commit
          // does; the next pick then starts from the full level.
          setQuery("");
        }
        return;
      }

      if (currentCascade) {
        const next = applyCascadeSelection(
          currentIndex,
          current,
          node.value,
          selecting,
          currentIsSelectable,
        );
        // `max` caps the whole gesture rather than truncating it: an arbitrary
        // prefix of a subtree is a selection nobody asked for. The refusal
        // changes nothing on screen, so the live region is its only witness.
        if (
          selecting &&
          currentMax != null &&
          next.length > currentMax &&
          next.length > current.length
        ) {
          announceNotice(currentLabels.maxReachedAnnouncement(currentMax));
          return;
        }
        emitSelection(next, node, selecting ? "select" : "deselect");
        // How many values the closure swept along is invisible from the one
        // row pressed, so the sweep says its number out loud, itself excluded.
        const before = new Set(current);
        const after = new Set(next);
        let swept = 0;
        for (const entry of selecting ? next : current) {
          if (entry === node.value) continue;
          if (selecting ? !before.has(entry) : !after.has(entry)) swept += 1;
        }
        if (swept > 0) {
          announceNotice(
            currentLabels.cascadeAnnouncement(node.label ?? node.value, swept, selecting),
          );
        }
        setQuery("");
        return;
      }

      if (current.includes(node.value)) {
        emitSelection(
          current.filter((v) => v !== node.value),
          node,
          "deselect",
        );
      } else if (currentMax == null || current.length < currentMax) {
        emitSelection([...current, node.value], node, "select");
      } else {
        // The plain-multiple twin of the cascade refusal above: just as silent.
        announceNotice(currentLabels.maxReachedAnnouncement(currentMax));
      }
      setQuery("");
    },
    [disabled, readOnly, emitSelection, setOpen, setQuery, announceNotice],
  );

  const handleComboboxValueChange = React.useCallback(
    (
      next: ComboboxPrimitive.ComboboxValueData<CascadeSelectNode<T>, boolean>,
      details: ChangeDetails<ComboboxPrimitive.ComboboxValueChangeReason>,
    ) => {
      const nextNodes = Array.isArray(next) ? next : next == null ? [] : [next];
      if (details.reason !== "item-press" && details.reason !== "remove-press") {
        setSelection(nextNodes.map((node) => node.value));
        return;
      }

      // The combobox reports the activated row; the cascade decides whether
      // that row opens a level, loads a page or changes the selection.
      details.cancel();
      const nextValues = new Set(nextNodes.map((node) => node.value));
      const added = nextNodes.find((node) => !selectedValues.includes(node.value));
      const removed = selectedValues.find((value) => !nextValues.has(value));
      const node = multiple
        ? (added ?? (removed != null ? resolveNode(removed) : null))
        : nextNodes[0];
      if (!node) return;
      if (isCascadeSelectMoreNode(node)) {
        if (details.reason === "item-press")
          loadMore(getCascadeSelectMoreParent(node) ?? CASCADE_SELECT_ROOT_KEY);
      } else if (details.reason === "item-press" && !isSelectable(node) && isBranch(node)) {
        navigate(node);
      } else {
        commit(node);
      }
    },
    [
      selectedValues,
      multiple,
      resolveNode,
      loadMore,
      isSelectable,
      isBranch,
      navigate,
      commit,
      setSelection,
    ],
  );

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean, details: ChangeDetails<ComboboxPrimitive.ComboboxOpenChangeReason>) => {
      // Selection closes only when the cascade's commit policy says so.
      if (
        !nextOpen &&
        (inline ||
          details.reason === "item-press" ||
          (details.reason === "escape-key" && hasOpenFlyout()))
      ) {
        details.cancel();
        return;
      }

      // Captured for the wrapped `onOpenChange`, which runs synchronously
      // inside `setOpen`, so a ref written just before the call is exact.
      openReasonRef.current = details.reason ?? "none";
      setOpen(nextOpen);

      if (!nextOpen) {
        setQuery("");
        return;
      }

      // Opening onto the level holding the selection is the difference
      // between "edit this" and "start over". Not in a tree, where `path`
      // does nothing and the live region announced a level nobody could see.
      if (revealSelected) {
        setQuery("");
        const first = toArray(value)[0];
        if (mode !== "tree") {
          setPathWithReason(
            first
              ? getCascadeSelectPath(index, first)
                  .slice(0, -1)
                  .map((node) => node.value)
              : [],
            "reveal",
          );
        }
      }
    },
    [
      setOpen,
      setQuery,
      revealSelected,
      value,
      index,
      mode,
      setPathWithReason,
      hasOpenFlyout,
      inline,
    ],
  );

  // NOT memoised further: render props must be the current closure, and only
  // rows consume this. See `CascadeSelectRenderContextValue`.
  const renderContext = React.useMemo(
    () => ({ renderItem, renderLabel }),
    [renderItem, renderLabel],
  );

  /** The stable half: nothing in these deps moves on a keystroke, a level
   * change or a highlight, which is what makes `React.memo` on `CascadeSelectItem`
   * hold while the user types. Destructured off `loader` so the memo depends
   * on its `[]`-dep callbacks, not the object it republishes per load. */
  const actionsValue = React.useMemo<CascadeSelectActionsContextValue<T>>(
    () => ({
      index,
      mode,
      multiple,
      cascade,
      branchesSelectable,
      indicator,
      expandTrigger,
      actions: resolvedActions,
      searchScope,
      maxHeight,
      inline: !!inline,
      invalid: !!invalid,
      id,
      inputRef,
      triggerElement,
      setTriggerElement,
      baseId,
      labels,
      virtualized,
      registerVirtualRenderer,
      virtualize,
      virtualizeThreshold,
      estimateRowSize,
      overscan,
      hasLoader,
      loadMore,
      retryLevel,
      retrySearch,
      invalidateLevel,
      getIndex,
      getState,
      getHighlighted,
      highlightItem: controller.highlight,
      setPath,
      pushLevel,
      popLevel,
      goToDepth,
      toggleExpanded,
      setFlyoutOpen,
      hasOpenFlyout,
      setQuery,
      setSelection,
      commit,
      navigate,
      navigateAt,
      resolveNode,
      isBranch,
      isSelectable,
      isDisabled,
      isSelected,
      isIndeterminate,
      selectedDescendantCount,
    }),
    [
      index,
      mode,
      multiple,
      cascade,
      branchesSelectable,
      indicator,
      expandTrigger,
      resolvedActions,
      searchScope,
      maxHeight,
      inline,
      invalid,
      id,
      inputRef,
      triggerElement,
      baseId,
      labels,
      virtualized,
      registerVirtualRenderer,
      virtualize,
      virtualizeThreshold,
      estimateRowSize,
      overscan,
      hasLoader,
      loadMore,
      retryLevel,
      retrySearch,
      invalidateLevel,
      getIndex,
      getState,
      getHighlighted,
      controller,
      setPath,
      pushLevel,
      popLevel,
      goToDepth,
      toggleExpanded,
      setFlyoutOpen,
      hasOpenFlyout,
      setQuery,
      setSelection,
      commit,
      navigate,
      navigateAt,
      resolveNode,
      isBranch,
      isSelectable,
      isDisabled,
      isSelected,
      isIndeterminate,
      selectedDescendantCount,
    ],
  );

  const comboboxItems = React.useMemo(
    () =>
      renderedItems.map((node) => ({ value: node, label: node.label, disabled: isDisabled(node) })),
    [renderedItems, isDisabled],
  );

  const comboboxValue = React.useMemo(() => {
    if (multiple) return selectedValues.map(resolveNode);
    const first = selectedValues[0];
    return first === undefined ? null : resolveNode(first);
  }, [multiple, selectedValues, resolveNode]);

  return (
    // Providers store values with the item generic erased; the hooks re-apply
    // the caller's own `T` on the way back out.
    <CascadeSelectActionsContext.Provider
      value={actionsValue as unknown as CascadeSelectActionsContextValue}
    >
      <CascadeSelectStateContext.Provider
        value={stateValue as unknown as CascadeSelectStateContextValue}
      >
        <CascadeSelectHighlightContext.Provider value={highlightStore}>
          <CascadeSelectRenderContext.Provider
            value={renderContext as unknown as CascadeSelectRenderContextValue}
          >
            <Combobox<CascadeSelectNode<T>, boolean>
              items={comboboxItems}
              filter={false}
              controller={controller}
              value={comboboxValue}
              onValueChange={handleComboboxValueChange}
              open={inline || open}
              onOpenChange={handleOpenChange}
              onOpenChangeComplete={(next) => {
                if (
                  !next &&
                  (openReasonRef.current === "item-press" || openReasonRef.current === "escape-key")
                ) {
                  triggerElement?.focus();
                }
              }}
              query={query}
              onQueryChange={(next, details) => {
                if (details.reason === "input-change") setQuery(next);
                else details.cancel();
              }}
              multiple={multiple}
              disabled={disabled}
              name={name}
              form={form}
              required={required}
              readOnly={readOnly}
              locale={activeLocale}
              announcement={() => null}
              itemToValue={(item) => item.value}
              itemToLabel={(item) => item.label}
              isItemEqualToValue={(a, b) => a.value === b.value}
              onHighlight={(item, { index }) => {
                highlightedRef.current = item;
                highlightStore.set({ index, value: item?.value ?? null });
                prefetchNode(item ?? undefined);
              }}
            >
              {children}
            </Combobox>
          </CascadeSelectRenderContext.Provider>
        </CascadeSelectHighlightContext.Provider>
      </CascadeSelectStateContext.Provider>
    </CascadeSelectActionsContext.Provider>
  );
}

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

function CascadeSelectTrigger({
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

const EMPTY_CLASS = "flex w-full justify-center py-2 text-center text-sm text-muted-foreground";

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
function CascadeSelectChips({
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

function CascadeSelectChip({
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

export type CascadeSelectContentProps = React.ComponentProps<typeof ComboboxContent>;

function CascadeSelectContent({ className, anchor, ...props }: CascadeSelectContentProps) {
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
function CascadeSelectPanel({ className, render, ...props }: CascadeSelectPanelProps) {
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
function CascadeSelectList({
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
function CascadeSelectEmpty({ className, children, ...props }: CascadeSelectEmptyProps) {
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
function CascadeSelectStatus({ className, children, ...props }: CascadeSelectStatusProps) {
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

export {
  CascadeSelect,
  CascadeSelectTrigger,
  CascadeSelectChip,
  CascadeSelectChips,
  CascadeSelectContent,
  CascadeSelectPanel,
  CascadeSelectList,
  CascadeSelectEmpty,
  CascadeSelectStatus,
};

export {
  createCascadeSelectHighlightStore,
  useCascadeSelectActions,
  useCascadeSelectHighlight,
  useCascadeSelectRender,
  useCascadeSelectState,
};

export type {
  CascadeSelectActionsContextValue,
  CascadeSelectColumn,
  CascadeSelectHighlight,
  CascadeSelectHighlightStore,
  CascadeSelectItemState,
  CascadeSelectRenderContextValue,
  CascadeSelectStateContextValue,
};
