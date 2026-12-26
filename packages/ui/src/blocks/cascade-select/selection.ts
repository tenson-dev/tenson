"use client";

import * as React from "react";

import {
  useCascadeSelectActions,
  useCascadeSelectState,
  type CascadeSelectActionsContextValue,
  type CascadeSelectStateContextValue,
} from "./context";
import { getCascadeSelectPath } from "./tree";
import type { CascadeSelectNode } from "./types";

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
