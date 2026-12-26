import { buildTree, PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import { expect, it } from "vitest";

import {
  changePermissions,
  cloneRole,
  roleDiff,
  visiblePermissions,
  type RoleItem,
  type PermissionCatalogItem,
} from "@/components/system/role-matrix";

const item = {
  id: 1,
  parentId: null,
  name: "System",
  code: PERMISSIONS.SYSTEM,
  type: "DIR",
  icon: null,
  routeKey: null,
  sortOrder: 1,
} satisfies PermissionCatalogItem;
const tree = buildTree<PermissionCatalogItem>([
  item,
  { ...item, id: 2, parentId: 1, code: PERMISSIONS.SYSTEM_ROLE_LIST },
  { ...item, id: 3, parentId: 1, code: PERMISSIONS.SYSTEM_USER_LIST },
]);
const before: RoleItem = {
  id: 1,
  code: "example",
  name: "Example",
  status: "active",
  permissionCodes: [PERMISSIONS.SYSTEM, PERMISSIONS.SYSTEM_ROLE_LIST],
  customDeptIds: [7, 8],
  dataScope: "CUSTOM",
  userCount: 2,
  createdAt: "",
  updatedAt: "",
};

it("keeps structural ancestors, folded rows and ungrantable Permissions out of bulk changes", () => {
  const label = (code: string) => (code === PERMISSIONS.SYSTEM_ROLE_LIST ? "角色" : "");
  const visible = visiblePermissions(tree, "system", "角色", label, new Set());
  expect(visible.rows).toHaveLength(2);
  expect(visible.visible).toEqual([PERMISSIONS.SYSTEM_ROLE_LIST]);
  expect(visiblePermissions(tree, "", "ROLE:LIST", label, new Set()).visible).toEqual(
    visible.visible,
  );
  expect(visiblePermissions(tree, "", "", label, new Set([1])).visible).toEqual([
    PERMISSIONS.SYSTEM,
  ]);
  const grantable = new Set<string>([PERMISSIONS.SYSTEM_ROLE_LIST]);
  const restricted = [PERMISSIONS.SYSTEM_USER_LIST];
  const all = [...restricted, ...visible.visible];
  expect(changePermissions(restricted, all, grantable, "select")).toEqual(all);
  expect(changePermissions(all, all, grantable, "clear")).toEqual(restricted);
  expect(changePermissions(all, all, grantable, "invert")).toEqual(restricted);
});
it("compares authorization sets independently of names and order", () => {
  const renamed = {
    ...before,
    name: "New",
    permissionCodes: before.permissionCodes.toReversed(),
    customDeptIds: [8, 7],
  };
  expect(roleDiff(before, renamed)).toBeNull();
  expect(roleDiff(before, { ...before, status: "disabled" })).not.toBeNull();
  expect(
    roleDiff(before, {
      ...before,
      dataScope: "DEPT",
      customDeptIds: [],
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    }),
  ).toEqual({
    added: [PERMISSIONS.SYSTEM_USER_LIST],
    removed: before.permissionCodes,
    addedDepts: [],
    removedDepts: [7, 8],
  });
});
it("clones without a code and expands the protected Role using the current catalog", () => {
  expect(cloneRole(before, [], "Copy")).toEqual({
    name: "Copy",
    code: "",
    permissionCodes: before.permissionCodes,
    dataScope: "CUSTOM",
    customDeptIds: [7, 8],
  });
  expect(cloneRole({ ...before, code: SUPER_ADMIN_ROLE_CODE }, ["all"], "Copy")).toMatchObject({
    code: "",
    permissionCodes: ["all"],
    dataScope: "ALL",
    customDeptIds: [],
  });
});
