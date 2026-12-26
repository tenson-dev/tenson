export interface FlatTreeRecord {
  id: number;
  parentId: number | null;
}

export type TreeNode<T extends FlatTreeRecord> = T & {
  children: TreeNode<T>[];
};

export const MAX_LTREE_LABEL_LENGTH = 1_000;
export const MAX_LTREE_LABELS = 65_535;
export const MAX_LTREE_PATH_LENGTH = 65_535;

const LTREE_INTEGER_LABEL_RE = /^\d+$/u;

/**
 * Validates that a string is a canonical integer-ID PostgreSQL `ltree` path (`1`, `1.2`, `1.2.3`)
 * within PostgreSQL 17 `ltree` label length (`<= 1000` chars) and path length (`<= 65535`) bounds.
 */
export function isValidLtreePath(path: string | null | undefined): path is string {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_LTREE_PATH_LENGTH) {
    return false;
  }
  const labels = path.split(".");
  if (labels.length > MAX_LTREE_LABELS) {
    return false;
  }
  return labels.every(
    (label) =>
      label.length > 0 &&
      label.length <= MAX_LTREE_LABEL_LENGTH &&
      LTREE_INTEGER_LABEL_RE.test(label),
  );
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
    node.parentId = null;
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
