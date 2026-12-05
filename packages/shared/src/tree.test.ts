import { describe, expect, it } from "vitest";

import {
  buildTree,
  collectSubtreeValues,
  flattenTreeWithFilter,
  isLtreeDescendantOrEqual,
} from "./tree";

describe("@workspace/shared tree & ltree utilities", () => {
  it("matches exact and descendant ltree paths without false prefix collisions", () => {
    expect(isLtreeDescendantOrEqual("1", "1")).toBe(true);
    expect(isLtreeDescendantOrEqual("1.2.3", "1.2")).toBe(true);
    expect(isLtreeDescendantOrEqual("1.20", "1.2")).toBe(false);
    expect(isLtreeDescendantOrEqual("1", "1.2")).toBe(false);
    expect(isLtreeDescendantOrEqual("", "")).toBe(false);
    expect(isLtreeDescendantOrEqual(".1", "")).toBe(false);
  });

  it("builds a tree in O(n) preserving sibling order and promoting orphan or self-parent nodes to roots", () => {
    const tree = buildTree([
      { id: 1, parentId: null, name: "总公司" },
      { id: 2, parentId: 1, name: "华东区" },
      { id: 3, parentId: 2, name: "华东研发" },
      { id: 4, parentId: 999, name: "孤立分支" },
      { id: 5, parentId: 5, name: "自引用防死循环" },
    ]);

    expect(tree.map((node) => node.id)).toEqual([1, 4, 5]);
    expect(tree[0]?.children[0]?.children[0]?.name).toBe("华东研发");
    expect(collectSubtreeValues(tree[0]!, (node) => node.id)).toEqual([1, 2, 3]);
    expect(collectSubtreeValues(tree[2]!, (node) => node.id)).toEqual([5]);
  });

  it("flattens trees with collapse support and expands ancestor paths on keyword match", () => {
    const items = [
      { id: 1, parentId: null, name: "总公司" },
      { id: 2, parentId: 1, name: "华东区" },
      { id: 3, parentId: 2, name: "华东研发" },
      { id: 4, parentId: 1, name: "华西区" },
    ];

    const collapsed = flattenTreeWithFilter(items, new Set([2]), "");
    expect(collapsed.map((r) => [r.item.id, r.depth, r.hasChildren])).toEqual([
      [1, 0, true],
      [2, 1, true],
      [4, 1, false],
    ]);

    const filtered = flattenTreeWithFilter(items, new Set([1, 2]), "研发");
    expect(filtered.map((r) => [r.item.id, r.depth])).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ]);
  });
});
