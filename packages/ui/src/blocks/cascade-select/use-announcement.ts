"use client";

import * as React from "react";

import type { CascadeSelectStateContextValue } from "./context";
import type { CascadeSelectBaseProps } from "./props";
import {
  getCascadeSelectCount,
  isCascadeSelectMoreNode,
  matchesCascadeSelectQuery,
  normalizeCascadeSelectQuery,
} from "./tree";
import type { CascadeSelectLabels, CascadeSelectLoadState, CascadeSelectMode } from "./types";
import type { CascadeSelectPendingNavigation } from "./use-navigation";

// Word joiner. A polite region reads only MUTATIONS, so alternate it.
const ANNOUNCE_MARKER = "\u2060";

// Delay before a query result-count reaches the live region: polite
// announcements queue, and re-announcing per keystroke plays back stale
// counts. Only the count defers; every event-shaped one stays immediate.
const ANNOUNCE_DEBOUNCE = 150;

export function useAnnouncementSignal() {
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

  return { announceSignal, bumpAnnouncement, announceNotice };
}

type AnnouncementOptions<T> = Pick<
  CascadeSelectStateContextValue<T>,
  | "deepResults"
  | "query"
  | "renderedItems"
  | "index"
  | "expanded"
  | "currentParent"
  | "path"
  | "loadStates"
> &
  Pick<CascadeSelectBaseProps<T>, "filter" | "inline"> & {
    open: boolean;
    mode: CascadeSelectMode;
    announceSignal: ReturnType<typeof useAnnouncementSignal>["announceSignal"];
    labels: CascadeSelectLabels;
    currentLoadState: CascadeSelectLoadState | null;
    searchLoadState: CascadeSelectLoadState | null;
    pendingNavigation: CascadeSelectPendingNavigation | null;
  };
export function useCascadeAnnouncement<T>({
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
}: AnnouncementOptions<T>) {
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

  return announced.text;
}
