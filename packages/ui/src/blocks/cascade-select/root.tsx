"use client";

import { Combobox } from "@tenson/ui/components/combobox";
import type { ChangeDetails } from "@ui-sdk/core";
import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import * as React from "react";

import { useUiLocale } from "../../lib/locale";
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
  type CascadeSelectActionsContextValue,
  type CascadeSelectColumn,
  type CascadeSelectHighlight,
  type CascadeSelectHighlightStore,
  type CascadeSelectItemState,
  type CascadeSelectRenderContextValue,
  type CascadeSelectStateContextValue,
} from "./context";
import {
  useShallowStable,
  shallowEqualRecords,
  useControllable,
  toArray,
  shallowEqualItemLists,
} from "./controlled-state";
import { useCascadeSelectDevWarnings } from "./dev-warnings";
import { resolveCascadeSelectLabels } from "./labels";
import type { CascadeSelectProps, CascadeSelectPathChangeReason } from "./props";
import {
  buildCascadeSelectIndex,
  CASCADE_SELECT_ROOT_KEY,
  getCascadeSelectIndeterminateFrom,
  getCascadeSelectMoreParent,
  getCascadeSelectPath,
  getCascadeSelectSelectedDescendants,
  isCascadeSelectBranch,
  isCascadeSelectDisabled,
  isCascadeSelectMoreNode,
  isCascadeSelectSelectable,
} from "./tree";
import type {
  CascadeSelectActionItem,
  CascadeSelectChangeDetails,
  CascadeSelectLoadState,
  CascadeSelectNode,
} from "./types";
import { useAnnouncementSignal, useCascadeAnnouncement } from "./use-announcement";
import { useCascadeRows } from "./use-cascade-rows";
import { useCommittedRef } from "./use-committed-ref";
import { useLevelNavigation, useCascadeNavigation } from "./use-navigation";
import { useSelectionCommit } from "./use-selection-commit";
import { useVirtualization } from "./use-virtualization";

/** Stable empty array for the `actions` prop, so a cascade-select with no footer
 * does not republish the actions context on every render. */
const EMPTY_ACTIONS: CascadeSelectActionItem[] = [];

/** No default on `T`: inferred from `items`, so `node.data` arrives typed. */
export function CascadeSelect<T>({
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

  const {
    loader,
    loadStates,
    needsChildren,
    index,
    resolveNode,
    currentParentValue,
    currentParent,
    currentLevelKey,
    deepResults,
    levelItems,
    columns,
    treeRows,
    renderedItems,
  } = useCascadeRows({
    baseIndex,
    mode,
    expandedList,
    path,
    getChildren,
    onSearch,
    resolveValue,
    searchDebounce,
    loadKey,
    prefetch,
    onLoadError,
    open,
    inline,
    query,
    searchScope,
    selectedValues,
    filter,
    expanded,
  });
  const {
    active: hasLoader,
    loadMore,
    retryLevel,
    retrySearch,
    prefetchNode,
    invalidateLevel,
  } = loader;
  const levelKey = currentParentValue ?? "";
  const resetHighlight = React.useCallback(() => {
    controller.highlight(null);
  }, [controller]);

  React.useLayoutEffect(() => resetHighlight(), [levelKey, resetHighlight]);

  const { virtualized, registerVirtualRenderer } = useVirtualization({
    levelKey,
    virtualize,
    virtualizeThreshold,
    open,
    inline,
    itemCount: renderedItems.length,
  });
  const { announceSignal, bumpAnnouncement, announceNotice } = useAnnouncementSignal();
  const levels = useLevelNavigation({
    loader,
    setPathWithReason,
    setQuery,
    setExpandedList,
    bumpAnnouncement,
  });
  const { pendingNavigation, pushLevel, popLevel, goToDepth, toggleExpanded } = levels;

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

  const announcement = useCascadeAnnouncement({
    deepResults,
    query,
    filter,
    renderedItems,
    open,
    inline,
    mode,
    index,
    expanded,
    announceSignal,
    labels,
    currentParent,
    path,
    currentLoadState,
    searchLoadState,
    pendingNavigation,
    loadStates,
  });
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

  const latestRef = useCommittedRef({
    state: stateValue,
    mode,
    multiple,
    cascade,
    max,
    labels,
    closeOnSelect,
    onValueChange,
    resolveNode,
    isSelectable,
    needsChildren,
  });

  const getIndex = React.useCallback(() => latestRef.current.state.index, [latestRef]);
  const getState = React.useCallback(() => latestRef.current.state, [latestRef]);

  const { navigate, navigateAt } = useCascadeNavigation({
    latestRef,
    setPathWithReason,
    setQuery,
    bumpAnnouncement,
    resetHighlight,
    levels,
    loadStates,
    index,
    isDisabled,
    open,
    inline,
  });
  const { commit, setSelection } = useSelectionCommit({
    latestRef,
    setValue,
    disabled,
    readOnly,
    openReasonRef,
    setOpen,
    setQuery,
    announceNotice,
  });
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

export * from "./selection";

export type {
  CascadeSelectPathChangeReason,
  CascadeSelectBaseProps,
  CascadeSelectSingleProps,
  CascadeSelectMultipleProps,
  CascadeSelectProps,
} from "./props";

export {
  type CascadeSelectTriggerProps,
  CascadeSelectTrigger,
  useCascadeSelectAnchor,
  type CascadeSelectChipsProps,
  CascadeSelectChips,
  type CascadeSelectChipProps,
  CascadeSelectChip,
} from "./trigger";

export {
  type CascadeSelectContentProps,
  CascadeSelectContent,
  type CascadeSelectPanelProps,
  CascadeSelectPanel,
  type CascadeSelectListProps,
  CascadeSelectList,
  type CascadeSelectEmptyProps,
  CascadeSelectEmpty,
  type CascadeSelectStatusProps,
  CascadeSelectStatus,
} from "./panel";
