export interface FlatTreeRecord {
  id: number;
  parentId: number | null;
}

export type TreeNode<T extends FlatTreeRecord> = T & {
  children: TreeNode<T>[];
};

export interface FlattenedTreeRow<T extends FlatTreeRecord> {
  item: T;
  depth: number;
  hasChildren: boolean;
}

/**
 * Pure ltree containment check matching PostgreSQL `descendantPath::ltree <@ ancestorPath::ltree`
 * for integer-ID ltree paths (`1`, `1.2`, `1.2.3`).
 */
export function isLtreeDescendantOrEqual(descendantPath: string, ancestorPath: string): boolean {
  if (!descendantPath || !ancestorPath) return false;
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
 * Flattens a flat parent-referenced list into indented rows in O(n) time, supporting
 * expand/collapse state and keyword search (retaining ancestor paths of matching nodes).
 */
export function flattenTreeWithFilter<T extends FlatTreeRecord & { name: string }>(
  items: readonly T[],
  collapsedIds: ReadonlySet<number>,
  keyword: string,
): FlattenedTreeRow<T>[] {
  const trimmed = keyword.trim().toLowerCase();
  const byId = new Map<number, T>();
  for (const item of items) {
    byId.set(item.id, item);
  }

  const childrenMap = new Map<number | null, T[]>();
  for (const item of items) {
    const parentKey =
      item.parentId !== null && item.parentId !== item.id && byId.has(item.parentId)
        ? item.parentId
        : null;
    const list = childrenMap.get(parentKey);
    if (list) {
      list.push(item);
    } else {
      childrenMap.set(parentKey, [item]);
    }
  }

  const matchedIds = new Set<number>();
  if (trimmed) {
    for (const item of items) {
      if (item.name.toLowerCase().includes(trimmed)) {
        matchedIds.add(item.id);
        let parentId = item.parentId;
        while (parentId !== null && !matchedIds.has(parentId)) {
          matchedIds.add(parentId);
          parentId = byId.get(parentId)?.parentId ?? null;
        }
      }
    }
  }

  const rows: FlattenedTreeRow<T>[] = [];
  const walk = (parentId: number | null, depth: number) => {
    const children = childrenMap.get(parentId) ?? [];
    for (const item of children) {
      if (trimmed && !matchedIds.has(item.id)) continue;
      const hasChildren = (childrenMap.get(item.id)?.length ?? 0) > 0;
      rows.push({ item, depth, hasChildren });
      if (hasChildren && (trimmed || !collapsedIds.has(item.id))) {
        walk(item.id, depth + 1);
      }
    }
  };

  walk(null, 0);
  return rows;
}
