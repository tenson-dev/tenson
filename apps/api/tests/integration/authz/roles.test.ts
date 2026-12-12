import { schema } from "@workspace/db";
import {
  DATA_SCOPES,
  ERROR_CODES,
  errorResponseSchema,
  PERMISSION_CATALOG,
  PERMISSIONS,
} from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { roleItemSchema } from "../../../src/modules/roles/schema";
import { userItemSchema } from "../../../src/modules/users/schema";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../../support/harness";

describe("Spec 03-05 — Role CRUD, live permission updates, anti-escalation & delete guards (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let rootDeptId: number;
  let superAdminRoleId: number;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
    rootDeptId = harness.seeded!.rootDepartment.id;
    superAdminRoleId = harness.seeded!.superAdminRole.id;
    admin = await harness.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("exposes permission catalog and updates bound Users' live permissions immediately without ending Sessions", async () => {
    const permsRes = await admin.request("/api/permissions");
    expect(permsRes.status).toBe(200);
    const permsData = (await permsRes.json()) as { items: Array<{ code: string }> };
    expect(permsData.items).toHaveLength(PERMISSION_CATALOG.length);

    // Create a custom role with ONLY system:dept:list
    const createRes = await admin.json("/api/roles", "POST", {
      code: "dept_operator",
      name: "部门专员",
      dataScope: DATA_SCOPES.CUSTOM,
      permissionCodes: [PERMISSIONS.SYSTEM_DEPT_LIST],
      customDeptIds: [rootDeptId],
    });
    expect(createRes.status).toBe(201);
    const createdRole = roleItemSchema.parse(await createRes.json());
    expect(createdRole.permissionCodes).toEqual([PERMISSIONS.SYSTEM_DEPT_LIST]);
    expect(createdRole.customDeptIds).toEqual([rootDeptId]);

    // Bind a regular user to this role and sign in
    const userRes = await admin.json("/api/users", "POST", {
      email: "deptop@example.com",
      password: "Password123!",
      name: "Dept Operator",
      username: "deptop",
      deptId: rootDeptId,
      roleIds: [createdRole.id],
    });
    expect(userRes.status).toBe(201);
    const regularUser = userItemSchema.parse(await userRes.json());
    const userPath = `/api/users/${regularUser.id}`;
    expect((await admin.json(userPath, "PATCH", { name: "Department Operator" })).status).toBe(200);
    const listed = await admin.request("/api/roles?keyword=dept_operator");
    expect(await listed.json()).toMatchObject({ items: [{ id: createdRole.id, userCount: 1 }] });

    const userSession = await harness.signIn("deptop", "Password123!");

    // Before role update: can list departments (200), CANNOT create department (403)
    expect((await userSession.request("/api/departments")).status).toBe(200);
    expect(
      (
        await userSession.json("/api/departments", "POST", {
          parentId: rootDeptId,
          name: "未授权部门",
        })
      ).status,
    ).toBe(403);

    // Super Admin adds system:dept:create and DEPT_AND_CHILD to role -> bound User gets 201 immediately WITHOUT re-login!
    const patchRes = await admin.json(`/api/roles/${createdRole.id}`, "PATCH", {
      dataScope: DATA_SCOPES.DEPT_AND_CHILD,
      permissionCodes: [PERMISSIONS.SYSTEM_DEPT_LIST, PERMISSIONS.SYSTEM_DEPT_CREATE],
    });
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toMatchObject({ customDeptIds: [], userCount: 1 });

    const allowedCreate = await userSession.json("/api/departments", "POST", {
      parentId: rootDeptId,
      name: "实时生效部门",
    });
    expect(allowedCreate.status).toBe(201);
    expect((await userSession.request("/api/me")).status).toBe(200);

    // Super Admin disables the role -> bound User immediately drops to 403 while Session stays alive
    const disableRes = await admin.json(`/api/roles/${createdRole.id}`, "PATCH", {
      status: "disabled",
    });
    expect(disableRes.status).toBe(200);

    expect((await userSession.request("/api/departments")).status).toBe(403);
    expect((await userSession.request("/api/me")).status).toBe(200);

    // Deleting a role still assigned to regularUser is blocked (409)
    const delAssigned = await admin.json(`/api/roles/${createdRole.id}`, "DELETE");
    expect(delAssigned.status).toBe(409);
    expect(errorResponseSchema.parse(await delAssigned.json()).code).toBe(ERROR_CODES.CONFLICT);

    // After unbinding the user, deleting the role succeeds (200)
    expect((await admin.json(userPath, "PATCH", { roleIds: [] })).status).toBe(200);
    const detail = await admin.request(`/api/roles/${createdRole.id}`);
    expect(await detail.json()).toMatchObject({ userCount: 0 });
    const delUnassigned = await admin.json(`/api/roles/${createdRole.id}`, "DELETE");
    expect(delUnassigned.status).toBe(200);
  });

  it("clears only the Role bindings explicitly replaced with an empty list", async () => {
    const created = await admin.json("/api/roles", "POST", {
      code: "custom_bindings",
      name: "自定义部门角色",
      dataScope: DATA_SCOPES.CUSTOM,
      permissionCodes: [PERMISSIONS.SYSTEM_DEPT_LIST],
      customDeptIds: [rootDeptId],
    });
    const { id } = roleItemSchema.parse(await created.json());
    const path = `/api/roles/${id}`;
    expect((await admin.json(path, "PATCH", { permissionCodes: [] })).status).toBe(200);
    expect(await (await admin.request(path)).json()).toMatchObject({
      permissionCodes: [],
      customDeptIds: [rootDeptId],
    });

    const permissionCodes = [PERMISSIONS.SYSTEM_USER_LIST];
    expect((await admin.json(path, "PATCH", { permissionCodes })).status).toBe(200);
    expect((await admin.json(path, "PATCH", { customDeptIds: [] })).status).toBe(200);
    expect(await (await admin.request(path)).json()).toMatchObject({
      permissionCodes,
      customDeptIds: [],
    });
  });

  it("blocks non-Super-Admin privilege escalation and protects built-in super_admin Role", async () => {
    const { db } = harness;
    // Protecting super_admin role from update/delete even by Super Admin
    expect(
      (await admin.json(`/api/roles/${superAdminRoleId}`, "PATCH", { name: "篡改超管" })).status,
    ).toBe(403);
    expect((await admin.json(`/api/roles/${superAdminRoleId}`, "DELETE")).status).toBe(403);

    // Create a limited Role Manager (DEPT scope, only role:list/create/update/delete + user:list)
    const limitedRoleRes = await admin.json("/api/roles", "POST", {
      code: "junior_role_mgr",
      name: "初级角色管理员",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [
        PERMISSIONS.SYSTEM_ROLE_LIST,
        PERMISSIONS.SYSTEM_ROLE_CREATE,
        PERMISSIONS.SYSTEM_ROLE_UPDATE,
        PERMISSIONS.SYSTEM_ROLE_DELETE,
        PERMISSIONS.SYSTEM_USER_LIST,
      ],
    });
    expect(limitedRoleRes.status).toBe(201);
    const limitedRole = (await limitedRoleRes.json()) as { id: number };

    // Create a broader Role (ALL scope + user:delete) that junior must not be allowed to modify or delete
    const seniorRoleRes = await admin.json("/api/roles", "POST", {
      code: "senior_auditor",
      name: "高级全局角色",
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_DELETE],
    });
    expect(seniorRoleRes.status).toBe(201);
    const seniorRole = (await seniorRoleRes.json()) as { id: number };

    const juniorUser = await harness.createUser({
      email: "junior@example.com",
      password: "Password123!",
      name: "Junior Manager",
      username: "junior",
      deptId: rootDeptId,
    });
    await db.insert(schema.sysUserRoles).values({
      userId: juniorUser.id,
      roleId: limitedRole.id,
    });

    const junior = await harness.signIn("junior", "Password123!");

    // Escalation 1: attempting to grant unheld permission system:user:delete -> 403
    const permEscalation = await junior.json("/api/roles", "POST", {
      code: "escalated_perm",
      name: "越权角色",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_DELETE],
    });
    expect(permEscalation.status).toBe(403);

    // Escalation 2: attempting to grant broader Data Scope ALL -> 403
    const scopeEscalation = await junior.json("/api/roles", "POST", {
      code: "escalated_scope",
      name: "越权数据范围角色",
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(scopeEscalation.status).toBe(403);

    // Escalation 3: attempting to update or delete an existing broader Role -> 403 (row-locked inside tx)
    expect(
      (await junior.json(`/api/roles/${seniorRole.id}`, "PATCH", { name: "降权篡改" })).status,
    ).toBe(403);
    expect((await junior.json(`/api/roles/${seniorRole.id}`, "DELETE")).status).toBe(403);

    // Valid subset role creation succeeds -> 201, and junior can update/delete their own subset role
    const validSubset = await junior.json("/api/roles", "POST", {
      code: "valid_subset_role",
      name: "合规子集角色",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(validSubset.status).toBe(201);
    const subsetRole = (await validSubset.json()) as { id: number };

    // Escalation 4: attempting to escalate own subset role's Data Scope via PATCH -> 403
    expect(
      (await junior.json(`/api/roles/${subsetRole.id}`, "PATCH", { dataScope: DATA_SCOPES.ALL }))
        .status,
    ).toBe(403);

    expect(
      (await junior.json(`/api/roles/${subsetRole.id}`, "PATCH", { name: "合规子集角色-已更新" }))
        .status,
    ).toBe(200);
    expect((await junior.json(`/api/roles/${subsetRole.id}`, "DELETE")).status).toBe(200);
  });

  it("returns Role choices beyond the first page without exposing Permission bindings", async () => {
    const roles = await harness.db
      .insert(schema.sysRoles)
      .values(Array.from({ length: 103 }, (_, i) => ({ code: "option_" + i, name: "角色" + i })))
      .returning({
        id: schema.sysRoles.id,
        name: schema.sysRoles.name,
        code: schema.sysRoles.code,
      });
    const response = await admin.request("/api/roles/options");
    expect(response.status).toBe(200);
    const { items } = (await response.json()) as { items: unknown[] };
    expect(items).toEqual(expect.arrayContaining(roles));
  });
});
