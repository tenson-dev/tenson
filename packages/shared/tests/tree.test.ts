import {
  buildTree,
  collectSubtreeValues,
  filterTree,
  isLtreeDescendantOrEqual,
} from "@tenson/shared";
import { describe, expect, it } from "vitest";

describe("@tenson/shared tree & ltree utilities", () => {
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
    expect(tree.map((node) => node.parentId)).toEqual([null, null, null]);
    expect(tree[0]?.children[0]?.children[0]?.name).toBe("华东研发");
    expect(collectSubtreeValues(tree[0]!, (node) => node.id)).toEqual([1, 2, 3]);
    expect(collectSubtreeValues(tree[2]!, (node) => node.id)).toEqual([5]);
  });

  it("filters trees while retaining ancestor paths to matching descendants", () => {
    const tree = buildTree([
      { id: 1, parentId: null, name: "总公司" },
      { id: 2, parentId: 1, name: "华东区" },
      { id: 3, parentId: 2, name: "华东研发" },
      { id: 4, parentId: 1, name: "华西区" },
    ]);

    const filtered = filterTree(tree, (node) => node.name.includes("研发"));
    expect(filtered.map((n) => n.id)).toEqual([1]);
    expect(filtered[0]?.children.map((n) => n.id)).toEqual([2]);
    expect(filtered[0]?.children[0]?.children.map((n) => n.id)).toEqual([3]);
  });
});
