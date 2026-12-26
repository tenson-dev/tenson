"use client";

import * as React from "react";

import { cascadeSelectDevelopment, warnCascadeSelectOnce } from "./tree";
import { useCommittedRef } from "./use-committed-ref";

// Minimal controlled/uncontrolled resolver, hand-rolled because the repo has
// no shared `useControllableState`; the root needs it five times.
export function useControllable<V>(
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

  const latestRef = useCommittedRef({ value, controlled, isControlled, onChange });

  const set = React.useCallback(
    (next: V | ((prev: V) => V)) => {
      const current = latestRef.current.value;
      const resolved = typeof next === "function" ? (next as (prev: V) => V)(current) : next;
      if (Object.is(resolved, current)) {
        // Dedup against the last PROP, not the optimistic advance: a parent that
        // declines re-renders nothing, so deduping on the advance left the popup
        // un-dismissable from the second Escape on.
        if (!latestRef.current.isControlled || Object.is(resolved, latestRef.current.controlled)) {
          return;
        }
      }

      // Advance now so two updates in ONE batch compose, rather than the second
      // reading a stale value and its `Object.is` dedup dropping it.
      latestRef.current = { ...latestRef.current, value: resolved };

      if (!latestRef.current.isControlled) setUncontrolled(resolved);
      latestRef.current.onChange?.(resolved);
    },
    [latestRef],
  );

  return [value, set];
}

export function shallowEqualRecords(a: object, b: object): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.is(left[key], right[key])) return false;
  }
  return true;
}

export function shallowEqualItemLists(a: readonly object[], b: readonly object[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, index) => {
    const other = b[index];
    return item === other || (other !== undefined && shallowEqualRecords(item, other));
  });
}

// Reuses the previous value while the next merely says the same thing: an
// inline `labels`/`actions` otherwise republishes the actions context, and
// with it every row. Adjust-state-during-render, not a ref.
export function useShallowStable<V>(value: V, equal: (a: V & object, b: V & object) => boolean): V {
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

/** Normalizes to an array. `""` is "no selection", not a node: it is the
 * uncontrolled default, and resolving it would render a blank chip. */
export function toArray(value: string | string[] | undefined): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) return value.filter((entry) => entry !== "");
  return value === "" ? [] : [value];
}
