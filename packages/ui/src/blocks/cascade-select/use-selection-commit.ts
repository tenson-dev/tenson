"use client";

import * as React from "react";

import type { CascadeSelectActionsContextValue, CascadeSelectStateContextValue } from "./context";
import type { CascadeSelectBaseProps } from "./props";
import { applyCascadeSelection, getCascadeSelectPath, isCascadeSelectDisabled } from "./tree";
import type {
  CascadeSelectChangeDetails,
  CascadeSelectChangeReason,
  CascadeSelectNode,
} from "./types";

type SelectionOptions<T> = Pick<CascadeSelectBaseProps<T>, "disabled" | "readOnly"> & {
  latestRef: React.RefObject<
    Pick<
      CascadeSelectActionsContextValue<T>,
      "multiple" | "cascade" | "labels" | "isSelectable" | "resolveNode"
    > & {
      state: CascadeSelectStateContextValue<T>;
      max?: number;
      closeOnSelect: boolean;
      onValueChange?: (value: string | string[], details: CascadeSelectChangeDetails<T>) => void;
    }
  >;
  setValue: (next: string | string[]) => void;
  openReasonRef: React.RefObject<string>;
  setOpen: (open: boolean) => void;
  setQuery: (query: string) => void;
  announceNotice: (notice: string) => void;
};

export function useSelectionCommit<T>({
  latestRef,
  setValue,
  disabled,
  readOnly,
  openReasonRef,
  setOpen,
  setQuery,
  announceNotice,
}: SelectionOptions<T>) {
  // The one place the selection changes, so `onValueChange` reports the same
  // shape whatever caused it: a row press, drag-select, or the headless hooks.
  const emitSelection = React.useCallback(
    (
      nextValues: string[],
      node: CascadeSelectNode<T> | null,
      reason: CascadeSelectChangeReason,
    ) => {
      const {
        state: { selectedValues: current, index: currentIndex },
        multiple: currentMultiple,
        onValueChange: emit,
        resolveNode: resolve,
      } = latestRef.current;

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
    [latestRef, setValue],
  );

  const setSelection = React.useCallback(
    (values: string[], reason?: CascadeSelectChangeReason) => {
      const {
        state: { selectedValues: current },
        resolveNode: resolve,
      } = latestRef.current;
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
    [latestRef, emitSelection],
  );

  const commit = React.useCallback(
    (node: CascadeSelectNode<T>) => {
      if (disabled || readOnly) return;
      const {
        multiple: currentMultiple,
        cascade: currentCascade,
        state: { selectedValues: current, index: currentIndex },
        max: currentMax,
        isSelectable: currentIsSelectable,
        labels: currentLabels,
        closeOnSelect: currentCloseOnSelect,
      } = latestRef.current;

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
    [
      latestRef,
      disabled,
      readOnly,
      emitSelection,
      openReasonRef,
      setOpen,
      setQuery,
      announceNotice,
    ],
  );

  return { setSelection, commit };
}
