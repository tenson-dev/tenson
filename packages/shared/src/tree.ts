export interface FlatTreeRecord {
  id: number;
  parentId: number | null;
}

export type TreeNode<T extends FlatTreeRecord> = T & {
  children: TreeNode<T>[];
};

const LTREE_INTEGER_PATH_RE = /^\d+(?:\.\d+)*$/u;

/**
 * Validates that a string is a canonical integer-ID PostgreSQL `ltree` path (`1`, `1.2`, `1.2.3`).
 */
export function isValidLtreePath(path: string | null | undefined): path is string {
  return typeof path === "string" && LTREE_INTEGER_PATH_RE.test(path);
}

/**
 * Pure ltree containment check matching PostgreSQL `descendantPath::ltree <@ ancestorPath::ltree`
 * for integer-ID ltree paths (`1`, `1.2`, `1.2.3`).
 */
export function isLtreeDescendantOrEqual(descendantPath: string, ancestorPath: string): boolean {
  if (!isValidLtreePath(descendantPath) || !isValidLtreePath(ancestorPath)) return false;
  return descendantPath === ancestorPath || descendantPath.startsWith(`${ancestorPath}.`);
}

/**
 * Builds a forest of typed tree nodes from flat parent-referenced records in O(n) time,
 * preserving sibling order from the input array.
 */
export function buildTree<T extends FlatTreeRecord>(flat: readonly T[]): TreeNode<T>[] {
  const byId = new Map<number, TreeNode<T>>();
  const roots: TreeNode<T>[] = [];

  for (const item of flat) {
    byId.set(item.id, { ...item, children: [] });
  }

  for (const item of flat) {
    const node = byId.get(item.id)!;
    if (item.parentId !== null && item.parentId !== item.id) {
      const parent = byId.get(item.parentId);
      if (parent) {
        parent.children.push(node);
        continue;
      }
    }
    roots.push(node);
  }

  return roots;
}

/**
 * Collects a projected value across a tree node and all of its descendants in pre-order.
 */
export function collectSubtreeValues<T extends { children: readonly T[] }, R>(
  node: T,
  select: (item: T) => R,
): R[] {
  const values: R[] = [select(node)];
  for (const child of node.children) {
    values.push(...collectSubtreeValues(child, select));
  }
  return values;
}

/**
 * Recursively filters a tree, retaining any node matching `predicate` together with all ancestor
 * nodes along the path to matching descendants.
 */
export function filterTree<T extends { children?: readonly T[] }>(
  nodes: readonly T[],
  predicate: (node: T) => boolean,
): T[] {
  const results: T[] = [];
  for (const node of nodes) {
    const filteredChildren = node.children ? filterTree(node.children, predicate) : [];
    if (predicate(node) || filteredChildren.length > 0) {
      results.push({ ...node, children: filteredChildren });
    }
  }
  return results;
}
