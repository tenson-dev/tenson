"use client";

import * as React from "react";

import {
  cascadeSelectDevelopment,
  findCascadeSelectDataIssues,
  warnCascadeSelectOnce,
} from "./tree";
import type {
  CascadeSelectMode,
  CascadeSelectNode,
  CascadeSelectSearchScope,
  CascadeSelectSelectable,
} from "./types";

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
export function useCascadeSelectDevWarnings<T>(options: CascadeSelectDevOptions<T>) {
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
