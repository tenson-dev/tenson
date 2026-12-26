"use client";

import * as React from "react";

import type { CascadeSelectLoader } from "./async";
import type { CascadeSelectActionsContextValue, CascadeSelectStateContextValue } from "./context";
import type { CascadeSelectPathChangeReason } from "./props";
import { getCascadeSelectPath, isCascadeSelectDisabled } from "./tree";
import type { CascadeSelectMode, CascadeSelectNode } from "./types";

/** A navigation waiting on a fetch. The `kind`s differ: a drill appends, a
 * columns press replaces the trail from `depth`, a search hit swaps in its own
 * `trail`, a tree press expands. */
export type CascadeSelectPendingNavigation =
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

type LevelControls = {
  setPathWithReason: (
    path: React.SetStateAction<string[]>,
    reason: CascadeSelectPathChangeReason,
  ) => void;
  setQuery: (query: string) => void;
  bumpAnnouncement: (toggled: string | null) => void;
};

export function useLevelNavigation<T>({
  loader,
  setPathWithReason,
  setQuery,
  setExpandedList,
  bumpAnnouncement,
}: LevelControls & {
  loader: CascadeSelectLoader<T>;
  setExpandedList: (next: React.SetStateAction<string[]>) => void;
}) {
  const { ensureLevel, retryLevel: retryLoaderLevel } = loader;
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

  return {
    pendingNavigation,
    setPendingNavigation,
    requestChildren,
    pushLevel,
    popLevel,
    goToDepth,
    toggleExpanded,
  };
}

type NavigationOptions<T> = LevelControls &
  Pick<CascadeSelectActionsContextValue<T>, "index" | "isDisabled"> & {
    latestRef: React.RefObject<{
      state: CascadeSelectStateContextValue<T>;
      mode: CascadeSelectMode;
      needsChildren: (node: CascadeSelectNode<T>) => boolean;
    }>;
    levels: ReturnType<typeof useLevelNavigation<T>>;
    resetHighlight: () => void;
    loadStates: CascadeSelectStateContextValue<T>["loadStates"];
    open: boolean;
    inline?: boolean;
  };

export function useCascadeNavigation<T>({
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
}: NavigationOptions<T>) {
  const { toggleExpanded, requestChildren, pushLevel, pendingNavigation, setPendingNavigation } =
    levels;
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
      const { path: current } = latestRef.current.state;
      const stays =
        trail.length === current.length && trail.every((entry, i) => entry === current[i]);
      if (stays) resetHighlight();
      else setPathWithReason(trail, "drill");
      setQuery("");
      bumpAnnouncement(null);
    },
    [latestRef, setPathWithReason, resetHighlight, setQuery, bumpAnnouncement],
  );

  const navigateAt = React.useCallback(
    (node: CascadeSelectNode<T>, depth: number) => {
      if (isCascadeSelectDisabled(latestRef.current.state.index, node)) return;
      if (latestRef.current.mode === "tree") {
        toggleExpanded(node.value);
        return;
      }
      if (latestRef.current.needsChildren(node)) {
        requestChildren(node, { value: node.value, kind: "at", depth });
        return;
      }
      goToLevelAt(node.value, depth);
    },
    [latestRef, toggleExpanded, goToLevelAt, requestChildren],
  );

  const navigate = React.useCallback(
    (node: CascadeSelectNode<T>) => {
      const {
        mode: currentMode,
        state: { deepResults: currentDeepResults, index: currentIndex, expanded: currentExpanded },
        needsChildren: pending,
      } = latestRef.current;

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
    [latestRef, toggleExpanded, goToTrail, pushLevel, requestChildren],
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
    setPendingNavigation,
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
  }, [open, inline, setPendingNavigation]);

  return { navigate, navigateAt };
}
