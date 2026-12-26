"use client";

import * as React from "react";

import { useCascadeSelectLoader } from "./async";
import type { CascadeSelectColumn, CascadeSelectStateContextValue } from "./context";
import type { CascadeSelectBaseProps } from "./props";
import {
  CASCADE_SELECT_ROOT_KEY,
  createCascadeSelectMoreNode,
  filterCascadeSelectLevel,
  flattenCascadeSelectTree,
  getCascadeSelectChildren,
  getCascadeSelectListedValues,
  getCascadeSelectPath,
  matchesCascadeSelectQuery,
  mergeCascadeSelectIndex,
  normalizeCascadeSelectQuery,
  searchCascadeSelectDeep,
  withCascadeSelectMoreRow,
} from "./tree";
import type {
  CascadeSelectFlatNode,
  CascadeSelectMode,
  CascadeSelectNode,
  CascadeSelectSearchScope,
} from "./types";

type RowOptions<T> = Pick<
  CascadeSelectBaseProps<T>,
  | "getChildren"
  | "onSearch"
  | "resolveValue"
  | "searchDebounce"
  | "loadKey"
  | "prefetch"
  | "onLoadError"
  | "inline"
  | "filter"
> &
  Pick<CascadeSelectStateContextValue<T>, "path" | "query" | "selectedValues" | "expanded"> & {
    baseIndex: CascadeSelectStateContextValue<T>["index"];
    mode: CascadeSelectMode;
    expandedList: string[];
    open: boolean;
    searchScope: CascadeSelectSearchScope;
  };
/** The `onSearch` scope of a global search: no path, so the whole tree. */
const GLOBAL_SEARCH_PATH: string[] = [];

export function useCascadeRows<T>({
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
}: RowOptions<T>) {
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

  return {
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
  };
}
