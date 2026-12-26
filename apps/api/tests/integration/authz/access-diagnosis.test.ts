import { schema } from "@tenson/db";
import { type DataScope, PERMISSIONS } from "@tenson/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accessDiagnosisSchema, diagnosisUsersSchema } from "../../../src/modules/authz/schema";
import {
  departmentItemSchema,
  departmentListResponseSchema,
} from "../../../src/modules/departments/schema";
import {
  roleItemSchema,
  roleListResponseSchema,
  roleOptionsResponseSchema,
} from "../../../src/modules/roles/schema";
import { userItemSchema } from "../../../src/modules/users/schema";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../../support/harness";

const diagnose = PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE;
const read = PERMISSIONS.SYSTEM_DEPT_LIST;
const password = "Password123!";
const endpoint = "/api/authz/diagnosis";
const keyInput = {
  name: "Diagnostics",
  expiresAt: "2099-01-01T00:00:00.000Z",
  permissions: [diagnose],
};

describe("Scoped catalogs and Access Diagnosis", () => {
  let h: ApiTestHarness;
  let admin: TestSession;
  let inspector: TestSession;
  let root: number;
  let hidden: number;
  let leaf: number;
  let inspectorId: string;
  async function department(parentId: number, name: string) {
    const res = await admin.json("/api/departments", "POST", { parentId, name });
    expect(res.status).toBe(201);
    return departmentItemSchema.parse(await res.json()).id;
  }
  async function role(
    code: string,
    dataScope: DataScope,
    permissionCodes: string[],
    customDeptIds: number[] = [],
  ) {
    const res = await admin.json("/api/roles", "POST", {
      code,
      name: code,
      dataScope,
      permissionCodes,
      customDeptIds,
    });
    expect(res.status).toBe(201);
    return roleItemSchema.parse(await res.json()).id;
  }
  async function user(username: string, roleIds: number[], deptId = leaf, serviceAccount = false) {
    const res = await admin.json(serviceAccount ? "/api/service-accounts" : "/api/users", "POST", {
      username,
      name: username,
      email: username + "@example.test",
      deptId,
      roleIds,
      ...(serviceAccount ? {} : { password }),
    });
    expect(res.status).toBe(201);
    return userItemSchema.parse(await res.json()).id;
  }
  function url(targetUserId: string, params: Record<string, string> = {}) {
    return endpoint + "?" + new URLSearchParams({ targetUserId, ...params });
  }
  async function check(
    session: TestSession,
    targetId: string,
    params: Record<string, string> = {},
  ) {
    const res = await session.request(url(targetId, params));
    expect(res.status).toBe(200);
    const raw = await res.json();
    // 在 Zod 去掉未声明字段之前检查实际响应。
    expect(JSON.stringify(raw)).not.toMatch(
      /"token"|"tokenHash"|"lastUsedIp"|"customDeptIds"|"deptPath"/,
    );
    return accessDiagnosisSchema.parse(raw);
  }
  beforeAll(async () => {
    h = await createApiTestHarness({ seed: true });
    admin = await h.signIn("admin", "Admin123!");
    root = h.seeded!.rootDepartment.id;
    hidden = await department(root, "Private parent");
    leaf = await department(hidden, "Visible leaf");
    inspectorId = await user("diagnoser", [await role("diagnoser", "DEPT", [diagnose])]);
    inspector = await h.signIn("diagnoser", password);
  });
  afterAll(async () => {
    await h?.dispose();
  });

  it("prunes isolated Department paths and filters Role pages, options and details before hydration", async () => {
    const reader = await role(
      "regional",
      "CUSTOM",
      [PERMISSIONS.SYSTEM_ROLE_LIST, PERMISSIONS.SYSTEM_ROLE_CREATE],
      [leaf],
    );
    await user("regional", [reader], root);
    const session = await h.signIn("regional", password);
    const deptList = departmentListResponseSchema.parse(
      await (await session.request("/api/departments")).json(),
    );
    expect(deptList.items).toMatchObject([
      { id: leaf, parentId: null, isRoot: false, path: String(leaf) },
    ]);
    const first = await role("matrix_first", "SELF", []);
    const upper = await role("matrix_upper", "SELF", [read]);
    const outside = await role("matrix_outside", "CUSTOM", [], [leaf, hidden]);
    const broad = await role("matrix_broad", "ALL", []);
    const second = await role("matrix_second", "CUSTOM", [], [leaf]);
    const page = roleListResponseSchema.parse(
      await (await session.request("/api/roles?keyword=matrix_&pageSize=1&page=2")).json(),
    );
    expect(page).toMatchObject({ total: 2, items: [{ id: second }] });
    const options = roleOptionsResponseSchema.parse(
      await (await session.request("/api/roles/options")).json(),
    );
    const ids = options.items.map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([first, second]));
    for (const id of [upper, outside, broad, h.seeded!.superAdminRole.id]) {
      expect(ids).not.toContain(id);
      expect((await session.request("/api/roles/" + id)).status).toBe(404);
    }
    expect((await admin.request("/api/roles/" + h.seeded!.superAdminRole.id)).status).toBe(200);
    expect(
      (
        await session.json("/api/roles", "POST", {
          code: "escalate",
          name: "Escalate",
          dataScope: "CUSTOM",
          customDeptIds: [root],
        })
      ).status,
    ).toBe(403);
  });

  it("explains live active and disabled Role grants with all three SELF outcomes without auditing reads", async () => {
    const self = await role("own_records", "SELF", [read]);
    const inactive = await role("former_grants", "ALL", [read, PERMISSIONS.SYSTEM_USER_LIST]);
    const target = await user("own_records", [self, inactive]);
    const owner = await h.signIn("own_records", password);
    await owner.request("/api/authz/me");
    expect(
      (await admin.json("/api/roles/" + inactive, "PATCH", { status: "disabled" })).status,
    ).toBe(200);
    expect((await owner.request(endpoint + "/users")).status).toBe(403);
    const ownTree = departmentListResponseSchema.parse(
      await (await owner.request("/api/departments")).json(),
    );
    expect(ownTree.items).toMatchObject([{ id: leaf, parentId: null, path: String(leaf) }]);
    expect((await inspector.request("/api/users")).status).toBe(403);
    expect((await inspector.request("/api/departments")).status).toBe(200);
    const before = await h.db.$count(schema.sysAuditLogs);
    const params = { targetDeptId: String(leaf), permissionCode: read };
    const result = await check(inspector, target, params);
    expect(result).toMatchObject({
      verdict: "conditional",
      reason: "creator_required",
      dataScopes: [{ roleId: self, verdict: "conditional" }],
    });
    expect(result.roles.find((item) => item.id === inactive)?.inactiveReason).toBe("role_disabled");
    expect(result.permissions.find((item) => item.code === read)).toMatchObject({
      effective: true,
      sourceRoleIds: [self],
      disabledRoleIds: [inactive],
    });
    expect((await check(inspector, target, { ...params, createdByUserId: target })).verdict).toBe(
      "allowed",
    );
    expect(
      (await check(inspector, target, { ...params, createdByUserId: inspectorId })).verdict,
    ).toBe("denied");
    expect(
      (await check(inspector, target, { ...params, permissionCode: PERMISSIONS.SYSTEM_USER_LIST }))
        .reason,
    ).toBe("permission_missing");
    expect(await h.db.$count(schema.sysAuditLogs)).toBe(before);
    expect(
      (await admin.json("/api/users/" + target + "/status", "POST", { banned: true })).status,
    ).toBe(200);
    expect(await check(inspector, target)).toMatchObject({
      verdict: "denied",
      reason: "user_disabled",
      user: { banned: true },
    });
  });

  it("hides out-of-scope Users, Super Admins and Department identities, even under ALL", async () => {
    const outside = await user("private_user", [], hidden);
    const target = await user("wide_user", [
      await role("all_records", "ALL", [read]),
      await role("extra", "CUSTOM", [], [hidden]),
    ]);
    const search = diagnosisUsersSchema.parse(
      await (await inspector.request(endpoint + "/users")).json(),
    );
    expect(search.items.map((item) => item.id)).toContain(target);
    expect(search.items.map((item) => item.id)).not.toContain(outside);
    expect((await inspector.request(url(outside))).status).toBe(404);
    const allInspector = await role("wide_inspector", "ALL", [diagnose]);
    await user("wide_inspector", [allInspector]);
    const wide = await h.signIn("wide_inspector", password);
    expect((await wide.request(url(h.seeded!.superAdminUserId))).status).toBe(404);
    expect(await (await wide.request(endpoint + "/users?keyword=admin")).json()).toMatchObject({
      items: [],
    });
    const result = await check(inspector, target);
    expect(result).toMatchObject({
      visibleDepartmentCount: 1,
      hiddenDepartmentCount: 2,
      departmentPreview: [{ id: leaf }],
    });
    expect(JSON.stringify(result)).not.toContain("Private parent");
    for (let i = 0; i < 20; i++) await department(hidden, "Branch " + i);
    const broad = await check(wide, target);
    expect(broad.visibleDepartmentCount).toBe(23);
    expect(broad.departmentPreview).toHaveLength(20);
    expect((await check(inspector, target)).hiddenDepartmentCount).toBe(22);
    for (const id of [hidden, 999999])
      expect((await inspector.request(url(target, { targetDeptId: String(id) }))).status).toBe(403);
  });

  it("accepts scoped Bearer calls and isolates personal keys during Impersonation and peer diagnosis", async () => {
    const issued = await inspector.json("/api/me/api-keys", "POST", keyInput);
    expect(issued.status).toBe(201);
    const key = (await issued.json()) as { id: string; token: string };
    const headers = { Authorization: "Bearer " + key.token };
    expect((await h.app.request(endpoint + "/users", { headers })).status).toBe(200);
    expect((await h.app.request(url(inspectorId), { headers })).status).toBe(200);
    for (const session of [admin, inspector]) {
      const result = await check(session, inspectorId, { apiKeyId: key.id });
      expect(result.apiKeys).toMatchObject([{ id: key.id }]);
      expect(JSON.stringify(result)).not.toContain(key.token);
    }
    await user("peer_reader", [await role("peer_reader", "DEPT", [diagnose])]);
    const peer = await h.signIn("peer_reader", password);
    const switched = await h.signIn("admin", "Admin123!");
    expect(
      switched.applyResponse(
        await switched.json("/api/users/" + inspectorId + "/impersonate", "POST"),
      ).status,
    ).toBe(200);
    for (const session of [peer, switched]) {
      expect((await check(session, inspectorId)).apiKeys).toEqual([]);
      expect((await session.request(url(inspectorId, { apiKeyId: key.id }))).status).toBe(404);
    }
    const adminKeyRes = await admin.json("/api/me/api-keys", "POST", keyInput);
    expect(adminKeyRes.status).toBe(201);
    const adminKey = (await adminKeyRes.json()) as { id: string };
    expect((await check(admin, h.seeded!.superAdminUserId)).isSuperAdmin).toBe(true);
    expect(
      (await check(admin, h.seeded!.superAdminUserId, { apiKeyId: adminKey.id })).isSuperAdmin,
    ).toBe(false);
  });
  it("exposes only active Service Account key metadata and intersects grants without changing Data Scope", async () => {
    const service = await user(
      "reports_bot",
      [await role("service_grants", "DEPT", [read, diagnose])],
      leaf,
      true,
    );
    const path = "/api/users/" + service + "/api-keys";
    const issued = await admin.json(path, "POST", keyInput);
    expect(issued.status).toBe(201);
    const key = (await issued.json()) as { id: string; token: string };
    const params = { targetDeptId: String(leaf), permissionCode: read };
    expect((await check(inspector, service, params)).verdict).toBe("allowed");
    const narrowed = await check(inspector, service, { ...params, apiKeyId: key.id });
    expect(narrowed).toMatchObject({
      reason: "api_key_restricted",
      verdict: "denied",
      dataScopes: [{ verdict: "allowed" }],
      apiKeys: [{ id: key.id }],
    });
    expect(JSON.stringify(narrowed)).not.toContain(key.token);
    expect((await admin.json(path + "/" + key.id, "DELETE")).status).toBe(200);
    expect((await check(inspector, service)).apiKeys).toEqual([]);
    expect((await inspector.request(url(service, { apiKeyId: key.id }))).status).toBe(404);
  });
});
