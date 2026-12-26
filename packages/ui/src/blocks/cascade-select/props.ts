import type * as React from "react";

import type {
  CascadeSelectGetChildren,
  CascadeSelectOnSearch,
  CascadeSelectResolveValue,
} from "./async";
import type { CascadeSelectItemState } from "./context";
import type {
  CascadeSelectActionItem,
  CascadeSelectChangeDetails,
  CascadeSelectLabels,
  CascadeSelectMode,
  CascadeSelectNode,
  CascadeSelectSearchScope,
  CascadeSelectSelectable,
} from "./types";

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
