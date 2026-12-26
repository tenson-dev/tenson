import type { ApiComponents } from "@tenson/api-client";
import {
  collectSubtreeValues,
  DATA_SCOPES,
  filterTree,
  SUPER_ADMIN_ROLE_CODE,
  type TreeNode,
} from "@tenson/shared";

export type RoleItem = ApiComponents["schemas"]["RoleItem"];
export type PermissionCatalogItem = ApiComponents["schemas"]["PermissionCatalogItem"];
export type PermissionTreeNode = TreeNode<PermissionCatalogItem>;

export function cloneRole(source: RoleItem, allCodes: string[], name: string) {
  const superAdmin = source.code === SUPER_ADMIN_ROLE_CODE;
  return {
    code: "",
    name,
    dataScope: superAdmin ? DATA_SCOPES.ALL : source.dataScope,
    customDeptIds: superAdmin ? [] : [...source.customDeptIds],
    permissionCodes: superAdmin ? allCodes : [...source.permissionCodes],
  };
}

type Authorization = Pick<RoleItem, "dataScope" | "status" | "customDeptIds" | "permissionCodes">;
export function roleDiff(before: Authorization, after: Authorization) {
  const oldCodes = new Set(before.permissionCodes);
  const nextCodes = new Set(after.permissionCodes);
  const oldDepartments = new Set(before.customDeptIds);
  const nextDepartments = new Set(after.customDeptIds);
  const added = [...nextCodes].filter((value) => !oldCodes.has(value));
  const removed = [...oldCodes].filter((value) => !nextCodes.has(value));
  const addedDepts = [...nextDepartments].filter((value) => !oldDepartments.has(value));
  const removedDepts = [...oldDepartments].filter((value) => !nextDepartments.has(value));
  if (
    !added.length &&
    !removed.length &&
    !addedDepts.length &&
    !removedDepts.length &&
    before.status === after.status &&
    before.dataScope === after.dataScope
  )
    return null;
  return { added, removed, addedDepts, removedDepts };
}

export function visiblePermissions(
  tree: readonly PermissionTreeNode[],
  moduleCode: string,
  query: string,
  label: (code: string) => string,
  collapsed: ReadonlySet<number>,
) {
  const term = query.trim().toLowerCase();
  const matches = (node: PermissionTreeNode) =>
    !term ||
    node.code.toLowerCase().includes(term) ||
    label(node.code).toLowerCase().includes(term);
  const modules = tree.filter((node) => !moduleCode || node.code === moduleCode);
  const filtered = term ? filterTree(modules, matches) : modules;
  const visible: string[] = [];
  const rows: { node: PermissionTreeNode; depth: number; affected: string[] }[] = [];
  function visit(node: PermissionTreeNode, depth: number) {
    // 搜索保留父节点用于定位，不能把仅用于展示层级的父权限一并授予。
    if (matches(node)) visible.push(node.code);
    const affected = collectSubtreeValues(node, (item) => item)
      .filter(matches)
      .map((item) => item.code);
    rows.push({ node, depth, affected });
    if (!collapsed.has(node.id)) for (const child of node.children) visit(child, depth + 1);
  }
  for (const root of filtered) visit(root, 0);
  return { rows, visible };
}

export function changePermissions(
  value: readonly string[],
  codes: readonly string[],
  grantable: ReadonlySet<string>,
  action: "select" | "clear" | "invert",
) {
  const next = new Set(value);
  for (const code of codes) {
    if (!grantable.has(code)) continue;
    if (action === "clear" || (action === "invert" && next.has(code))) next.delete(code);
    else next.add(code);
  }
  return [...next];
}
