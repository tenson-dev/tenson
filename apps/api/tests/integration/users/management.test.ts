import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  type TestSession,
} from "../../support/harness";

describe("Spec 03-06 — User management with read/write DataScope, anti-escalation & instant ban (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let superAdminUserId: string;
  let superAdminRoleId: number;
  let rootDeptId: number;
  let eastDeptId: number;
  let eastDevDeptId: number;
  let westDeptId: number;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
    rootDeptId = harness.seeded!.rootDepartment.id;
    superAdminUserId = harness.seeded!.superAdminUserId;
    superAdminRoleId = harness.seeded!.superAdminRole.id;

    admin = await harness.signIn("admin", "Admin123!");

    const eastRes = await admin.json("/api/departments", "POST", {
      parentId: rootDeptId,
      name: "华东区",
    });
    eastDeptId = ((await eastRes.json()) as { id: number }).id;

    const eastDevRes = await admin.json("/api/departments", "POST", {
      parentId: eastDeptId,
      name: "华东研发",
    });
    eastDevDeptId = ((await eastDevRes.json()) as { id: number }).id;

    const westRes = await admin.json("/api/departments", "POST", {
      parentId: rootDeptId,
      name: "华西区",
    });
    westDeptId = ((await westRes.json()) as { id: number }).id;
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("rolls back User creation with encrypted phone and password when initial Role binding fails", async () => {
    const roleRes = await admin.json("/api/roles", "POST", {
      code: "initial_binding_test",
      name: "Initial Role",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(roleRes.status).toBe(201);
    const { id: roleId } = (await roleRes.json()) as { id: number };
    const input = {
      username: "atomic_create_user",
      name: "Atomic creation",
      email: "atomic.create@example.com",
      password: "StoreWithRole123!",
      phone: "13856781888",
      deptId: rootDeptId,
      roleIds: [roleId],
    };

    await harness.pool.query(`
      CREATE FUNCTION fail_initial_binding() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'test Role binding insert failure';
      END;
      $$;
      CREATE CONSTRAINT TRIGGER fail_initial_binding AFTER INSERT ON sys_user_roles
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_initial_binding();
    `);
    try {
      const rejected = await admin.json("/api/users", "POST", input);
      expect(rejected.status).toBe(500);
      expect(
        (await harness.pool.query("SELECT id FROM sys_users WHERE username = $1", [input.username]))
          .rows,
      ).toEqual([]);
      const { rows: auditRows } = await harness.pool.query(
        `SELECT payload FROM sys_audit_logs
         WHERE action = 'system:user:create' AND status_code = 500
           AND payload->'request'->>'username' = $1`,
        [input.username],
      );
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0]?.payload).not.toHaveProperty("after");
    } finally {
      await harness.pool.query(`
        DROP TRIGGER fail_initial_binding ON sys_user_roles;
        DROP FUNCTION fail_initial_binding();
      `);
    }

    const created = await admin.json("/api/users", "POST", input);
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const { rows } = await harness.pool.query(
      `SELECT password_hash, phone_encrypted, sur.role_id::text AS role_id
       FROM sys_users JOIN sys_user_roles sur ON sur.user_id = sys_users.id
       WHERE sys_users.id = $1`,
      [id],
    );
    expect(rows).toEqual([
      {
        password_hash: expect.stringMatching(/^\$argon2id\$/u),
        phone_encrypted: expect.any(String),
        role_id: String(roleId),
      },
    ]);
    expect(rows[0]?.phone_encrypted).not.toContain(input.phone);
    await harness.signIn(input.username, input.password);
  });

  it("enforces read/write DataScope, subtree filtering, anti-escalation, live role/dept transfer, and instant ban revocation", async () => {
    // Create East Manager role (DEPT_AND_CHILD) and West Viewer role (CUSTOM: west) and Self role
    const eastRoleRes = await admin.json("/api/roles", "POST", {
      code: "east_user_mgr",
      name: "华东用户管理员",
      dataScope: DATA_SCOPES.DEPT_AND_CHILD,
      permissionCodes: [
        PERMISSIONS.SYSTEM_USER_LIST,
        PERMISSIONS.SYSTEM_USER_CREATE,
        PERMISSIONS.SYSTEM_USER_UPDATE,
        PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
      ],
    });
    expect(eastRoleRes.status).toBe(201);
    const eastRoleId = ((await eastRoleRes.json()) as { id: number }).id;

    const westCustomRoleRes = await admin.json("/api/roles", "POST", {
      code: "west_viewer",
      name: "华西查看员",
      dataScope: DATA_SCOPES.CUSTOM,
      customDeptIds: [westDeptId],
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(westCustomRoleRes.status).toBe(201);
    const westCustomRoleId = ((await westCustomRoleRes.json()) as { id: number }).id;

    const selfRoleRes = await admin.json("/api/roles", "POST", {
      code: "self_creator",
      name: "自建记录查看员",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(selfRoleRes.status).toBe(201);
    const selfRoleId = ((await selfRoleRes.json()) as { id: number }).id;

    // Super Admin creates East Manager, East Dev User, and West User
    const createEastMgr = await admin.json("/api/users", "POST", {
      username: "eastmgr",
      name: "华东经理",
      email: "eastmgr@example.com",
      password: "Password123!",
      deptId: eastDeptId,
      roleIds: [eastRoleId],
    });
    expect(createEastMgr.status).toBe(201);
    const eastMgr = (await createEastMgr.json()) as { id: string };

    const createEastDev = await admin.json("/api/users", "POST", {
      username: "eastdev",
      name: "华东研发成员",
      email: "eastdev@example.com",
      password: "Password123!",
      deptId: eastDevDeptId,
      roleIds: [],
    });
    expect(createEastDev.status).toBe(201);
    const eastDev = (await createEastDev.json()) as { id: string };

    const createWestUser = await admin.json("/api/users", "POST", {
      username: "westmember",
      name: "华西成员",
      email: "westmember@example.com",
      password: "Password123!",
      deptId: westDeptId,
      roleIds: [],
    });
    expect(createWestUser.status).toBe(201);
    const westUser = (await createWestUser.json()) as { id: string };

    // 1. Subtree deptId query: Super Admin filtering by eastDeptId sees both eastMgr and eastDev, excludes westUser & admin
    const subtreeList = await admin.request(`/api/users?deptId=${eastDeptId}`);
    expect(subtreeList.status).toBe(200);
    const subtreeIds = ((await subtreeList.json()) as { items: Array<{ id: string }> }).items.map(
      (u) => u.id,
    );
    expect(subtreeIds).toContain(eastMgr.id);
    expect(subtreeIds).toContain(eastDev.id);
    expect(subtreeIds).not.toContain(westUser.id);
    expect(subtreeIds).not.toContain(superAdminUserId);

    // 2. East Manager signs in: sees East + EastDev ONLY, cannot read or mutate WestUser or SuperAdmin
    const eastMgrSession = await harness.signIn("eastmgr", "Password123!");

    const eastMgrList = await eastMgrSession.request("/api/users");
    expect(eastMgrList.status).toBe(200);
    const eastMgrVisibleIds = (
      (await eastMgrList.json()) as { items: Array<{ id: string }> }
    ).items.map((u) => u.id);
    expect(eastMgrVisibleIds.sort()).toEqual([eastDev.id, eastMgr.id].sort());

    // Cross-department horizontal escalation blocked on read, edit, ban, reset-password, and create-in-west
    expect((await eastMgrSession.request(`/api/users/${westUser.id}`)).status).toBe(403);
    const outside = await eastMgrSession.json("/api/users/status", "POST", {
      userIds: [eastDev.id, westUser.id],
      banned: true,
    });
    expect(outside.status).toBe(403);
    expect(await (await admin.request(`/api/users/${eastDev.id}`)).json()).toMatchObject({
      banned: false,
    });
    expect(
      (await eastMgrSession.json(`/api/users/${westUser.id}`, "PATCH", { name: "越权改名" }))
        .status,
    ).toBe(403);
    expect(
      (await eastMgrSession.json(`/api/users/${westUser.id}/status`, "POST", { banned: true }))
        .status,
    ).toBe(403);
    expect(
      (
        await eastMgrSession.json(`/api/users/${westUser.id}/reset-password`, "POST", {
          newPassword: "HijackedPassword1!",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await eastMgrSession.json("/api/users", "POST", {
          username: "injectedwest",
          name: "越权注入",
          email: "injectedwest@example.com",
          password: "Password123!",
          deptId: westDeptId,
          roleIds: [],
        })
      ).status,
    ).toBe(403);

    // Vertical escalation blocked: cannot touch Super Admin or assign super_admin / out-of-scope role
    expect(
      (
        await eastMgrSession.json(`/api/users/${superAdminUserId}`, "PATCH", {
          name: "篡改超管",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await eastMgrSession.json(`/api/users/${eastDev.id}`, "PATCH", {
          roleIds: [superAdminRoleId],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await eastMgrSession.json(`/api/users/${eastDev.id}`, "PATCH", {
          roleIds: [westCustomRoleId],
        })
      ).status,
    ).toBe(403);

    // 3. East Manager creates an in-scope user under EastDev -> createdBy = eastMgr.id
    const eastCreatedRes = await eastMgrSession.json("/api/users", "POST", {
      username: "eastnewbie",
      name: "华东新人",
      email: "eastnewbie@example.com",
      password: "Password123!",
      deptId: eastDevDeptId,
      roleIds: [],
    });
    expect(eastCreatedRes.status).toBe(201);
    const eastNewbie = (await eastCreatedRes.json()) as { id: string; createdBy: string };
    expect(eastNewbie.createdBy).toBe(eastMgr.id);

    // 4. Multi-role union via HTTP: Super Admin reassigns eastMgr to [westCustomRoleId, selfRoleId]
    //    WITHOUT re-login, eastMgr immediately sees WestUser (CUSTOM) UNION eastNewbie (SELF)!
    const reassignRes = await admin.json(`/api/users/${eastMgr.id}`, "PATCH", {
      roleIds: [westCustomRoleId, selfRoleId],
    });
    expect(reassignRes.status).toBe(200);

    const unionListRes = await eastMgrSession.request("/api/users");
    expect(unionListRes.status).toBe(200);
    const unionIds = ((await unionListRes.json()) as { items: Array<{ id: string }> }).items.map(
      (u) => u.id,
    );
    expect(unionIds.sort()).toEqual([eastNewbie.id, westUser.id].sort());

    // 5. Reset password & instant ban revocation
    const eastDevSession = await harness.signIn("eastdev", "Password123!");
    expect((await eastDevSession.request("/api/me")).status).toBe(200);

    const banRes = await admin.json(`/api/users/${eastDev.id}/status`, "POST", {
      banned: true,
      banReason: "离职停用",
    });
    expect(banRes.status).toBe(200);

    // Very next request with eastDevSession immediately returns 401/403 (zero cache window)
    const afterBanMe = await eastDevSession.request("/api/me");
    expect([401, 403]).toContain(afterBanMe.status);

    // Unban + reset password -> new password logs in cleanly
    expect(
      (await admin.json(`/api/users/${eastDev.id}/status`, "POST", { banned: false })).status,
    ).toBe(200);
    expect(
      (
        await admin.json(`/api/users/${eastDev.id}/reset-password`, "POST", {
          newPassword: "NewPassword999!",
        })
      ).status,
    ).toBe(200);

    const reloginSession = await harness.signIn("eastdev", "NewPassword999!");
    expect((await reloginSession.request("/api/me")).status).toBe(200);

    // 6. Live Department transfer (调岗) refreshes Authorization Snapshot & DEPT Data Scope without re-login
    const deptOnlyRoleRes = await admin.json("/api/roles", "POST", {
      code: "dept_only_viewer",
      name: "本部门查看员",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(deptOnlyRoleRes.status).toBe(201);
    const deptOnlyRoleId = ((await deptOnlyRoleRes.json()) as { id: number }).id;

    expect(
      (await admin.json(`/api/users/${eastDev.id}`, "PATCH", { roleIds: [deptOnlyRoleId] })).status,
    ).toBe(200);

    const beforeTransferAuthz = (await (await reloginSession.request("/api/authz/me")).json()) as {
      deptId: number;
    };
    expect(beforeTransferAuthz.deptId).toBe(eastDevDeptId);

    // Transfer eastDev from eastDevDeptId to westDeptId -> without re-login, eastDev now sees westUser!
    expect(
      (await admin.json(`/api/users/${eastDev.id}`, "PATCH", { deptId: westDeptId })).status,
    ).toBe(200);

    const afterTransferAuthz = (await (await reloginSession.request("/api/authz/me")).json()) as {
      deptId: number;
    };
    expect(afterTransferAuthz.deptId).toBe(westDeptId);

    const afterTransferUsers = (await (await reloginSession.request("/api/users")).json()) as {
      items: Array<{ id: string }>;
    };
    expect(afterTransferUsers.items.map((u) => u.id)).toContain(westUser.id);
    expect(afterTransferUsers.items.map((u) => u.id)).not.toContain(eastNewbie.id);
  });

  it("blocks target-authority escalation, subtree-anchor escalation, Super Admin mutation by ALL-scoped non-Super-Admin, nested impersonation, and supports scoped DELETE", async () => {
    // Role with ALL DataScope + all user permissions (NOT super_admin)
    const allUserAdminRoleRes = await admin.json("/api/roles", "POST", {
      code: "global_user_admin",
      name: "全局用户管理员",
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [
        PERMISSIONS.SYSTEM_USER_LIST,
        PERMISSIONS.SYSTEM_USER_CREATE,
        PERMISSIONS.SYSTEM_USER_UPDATE,
        PERMISSIONS.SYSTEM_USER_DELETE,
        PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
        PERMISSIONS.SYSTEM_USER_IMPERSONATE,
      ],
    });
    expect(allUserAdminRoleRes.status).toBe(201);
    const allUserAdminRoleId = ((await allUserAdminRoleRes.json()) as { id: number }).id;

    // Role with DEPT DataScope + full user ops (co-located in East)
    const eastDeptOpsRoleRes = await admin.json("/api/roles", "POST", {
      code: "east_dept_ops",
      name: "华东本部门运营",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [
        PERMISSIONS.SYSTEM_USER_LIST,
        PERMISSIONS.SYSTEM_USER_CREATE,
        PERMISSIONS.SYSTEM_USER_UPDATE,
        PERMISSIONS.SYSTEM_USER_DELETE,
        PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
        PERMISSIONS.SYSTEM_USER_IMPERSONATE,
      ],
    });
    expect(eastDeptOpsRoleRes.status).toBe(201);
    const eastDeptOpsRoleId = ((await eastDeptOpsRoleRes.json()) as { id: number }).id;

    // Create co-located globalAdmin in East + eastOps in East + plainEastUser in East
    const globalAdmin = (await (
      await admin.json("/api/users", "POST", {
        username: "globaladmin",
        name: "全局非超管",
        email: "globaladmin@example.com",
        password: "Password123!",
        deptId: eastDeptId,
        roleIds: [allUserAdminRoleId],
      })
    ).json()) as { id: string };

    const eastOps = (await (
      await admin.json("/api/users", "POST", {
        username: "eastops",
        name: "华东部门操作员",
        email: "eastops@example.com",
        password: "Password123!",
        deptId: eastDeptId,
        roleIds: [eastDeptOpsRoleId],
      })
    ).json()) as { id: string };

    const eastVictim = (await (
      await admin.json("/api/users", "POST", {
        username: "eastplain",
        name: "华东普通成员",
        email: "eastplain@example.com",
        password: "Password123!",
        deptId: eastDeptId,
        roleIds: [],
      })
    ).json()) as { id: string };

    const globalAdminSession = await harness.signIn("globaladmin", "Password123!");
    const eastOpsSession = await harness.signIn("eastops", "Password123!");

    for (const [actor, protectedId] of [
      [eastOpsSession, globalAdmin.id],
      [globalAdminSession, superAdminUserId],
    ] as const) {
      const rejected = await actor.json("/api/users/status", "POST", {
        userIds: [eastVictim.id, protectedId],
        banned: true,
      });
      expect(rejected.status).toBe(403);
      expect(await (await admin.request(`/api/users/${eastVictim.id}`)).json()).toMatchObject({
        banned: false,
      });
    }

    // 1. Co-located target-authority protection (Blocker #1):
    //    eastOps (DEPT scope) shares eastDeptId with globalAdmin (ALL scope) -> ALL mutations MUST 403!
    expect(
      (await eastOpsSession.json(`/api/users/${globalAdmin.id}`, "PATCH", { name: "越权篡改上级" }))
        .status,
    ).toBe(403);
    expect(
      (
        await eastOpsSession.json(`/api/users/${globalAdmin.id}/reset-password`, "POST", {
          newPassword: "HijackedPassword2!",
        })
      ).status,
    ).toBe(403);
    expect(
      (await eastOpsSession.json(`/api/users/${globalAdmin.id}/impersonate`, "POST")).status,
    ).toBe(403);
    expect((await eastOpsSession.json(`/api/users/${globalAdmin.id}`, "DELETE")).status).toBe(403);

    // 2. ALL-scoped non-Super-Admin CAN see Super Admin in scope, yet MUST be blocked from mutating/impersonating/deleting Super Admin
    expect((await globalAdminSession.request(`/api/users/${superAdminUserId}`)).status).toBe(200);
    expect(
      (
        await globalAdminSession.json(`/api/users/${superAdminUserId}`, "PATCH", {
          name: "越权改超管",
        })
      ).status,
    ).toBe(403);
    expect(
      (await globalAdminSession.json(`/api/users/${superAdminUserId}/impersonate`, "POST")).status,
    ).toBe(403);
    expect((await globalAdminSession.json(`/api/users/${superAdminUserId}`, "DELETE")).status).toBe(
      403,
    );

    // Even Super Admin cannot impersonate Super Admin (self -> 400; another super_admin -> 403)
    expect((await admin.json(`/api/users/${superAdminUserId}/impersonate`, "POST")).status).toBe(
      400,
    );

    // 3. Subtree-anchor escalation (Blocker #3):
    //    Operator at eastDev with DEPT_AND_CHILD + CUSTOM([root]) MUST NOT assign DEPT_AND_CHILD to a user in root
    const subtreeRoleRes = await admin.json("/api/roles", "POST", {
      code: "subtree_mgr_role",
      name: "子树管理角色",
      dataScope: DATA_SCOPES.DEPT_AND_CHILD,
      permissionCodes: [
        PERMISSIONS.SYSTEM_USER_LIST,
        PERMISSIONS.SYSTEM_USER_CREATE,
        PERMISSIONS.SYSTEM_USER_UPDATE,
      ],
    });
    const subtreeRoleId = ((await subtreeRoleRes.json()) as { id: number }).id;

    const rootCustomRoleRes = await admin.json("/api/roles", "POST", {
      code: "root_node_only",
      name: "总部单节点",
      dataScope: DATA_SCOPES.CUSTOM,
      customDeptIds: [rootDeptId],
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    const rootCustomRoleId = ((await rootCustomRoleRes.json()) as { id: number }).id;

    await admin.json("/api/users", "POST", {
      username: "leafcombo",
      name: "叶子组合管理员",
      email: "leafcombo@example.com",
      password: "Password123!",
      deptId: eastDevDeptId,
      roleIds: [subtreeRoleId, rootCustomRoleId],
    });
    const leafComboSession = await harness.signIn("leafcombo", "Password123!");

    // Blocked on create in root with DEPT_AND_CHILD role
    expect(
      (
        await leafComboSession.json("/api/users", "POST", {
          username: "escalatedroot",
          name: "提权总部用户",
          email: "escalatedroot@example.com",
          password: "Password123!",
          deptId: rootDeptId,
          roleIds: [subtreeRoleId],
        })
      ).status,
    ).toBe(403);

    // Allowed on create in eastDev with DEPT_AND_CHILD role, then BLOCKED on dept transfer into root!
    const safeSubRes = await leafComboSession.json("/api/users", "POST", {
      username: "safesub",
      name: "合规叶子用户",
      email: "safesub@example.com",
      password: "Password123!",
      deptId: eastDevDeptId,
      roleIds: [subtreeRoleId],
    });
    expect(safeSubRes.status).toBe(201);
    const safeSub = (await safeSubRes.json()) as { id: string };

    expect(
      (await leafComboSession.json(`/api/users/${safeSub.id}`, "PATCH", { deptId: rootDeptId }))
        .status,
    ).toBe(403);

    // 4. Impersonation + nested impersonation rejection (Major #6)
    const impRes = await globalAdminSession.json(`/api/users/${eastOps.id}/impersonate`, "POST");
    expect(impRes.status).toBe(200);
    const impSession = createTestSession(harness.app, impRes.headers.getSetCookie());
    const impPayload = (await impRes.json()) as { userId: string; impersonatedBy: string | null };
    expect(impPayload.userId).toBe(eastOps.id);
    expect(impPayload.impersonatedBy).toBe(globalAdmin.id);

    const impMeRes = await impSession.request("/api/me");
    expect(impMeRes.status).toBe(200);
    expect(((await impMeRes.json()) as { impersonatedBy: string | null }).impersonatedBy).toBe(
      globalAdmin.id,
    );

    // While impersonating eastOps (who has system:user:impersonate), nested impersonation MUST 403!
    expect((await impSession.json(`/api/users/${eastVictim.id}/impersonate`, "POST")).status).toBe(
      403,
    );

    // 5. Disabled department rejects user creation (400)
    const disabledDeptRes = await admin.json("/api/departments", "POST", {
      parentId: rootDeptId,
      name: "停用部门",
      status: "disabled",
    });
    const disabledDeptId = ((await disabledDeptRes.json()) as { id: number }).id;
    expect(
      (
        await admin.json("/api/users", "POST", {
          username: "disableddeptuser",
          name: "停用部门用户",
          email: "disableddeptuser@example.com",
          password: "Password123!",
          deptId: disabledDeptId,
          roleIds: [],
        })
      ).status,
    ).toBe(400);

    // 6. Scoped DELETE /api/users/{id}: self-delete 400, rejected delete preserves target Session, valid in-scope delete 200 + immediate session revocation
    expect((await eastOpsSession.json(`/api/users/${eastOps.id}`, "DELETE")).status).toBe(400);
    expect(
      (await globalAdminSession.json(`/api/users/${harness.seeded!.superAdminUserId}`, "DELETE"))
        .status,
    ).toBe(403);
    expect((await admin.request("/api/me")).status).toBe(200);

    const victimSession = await harness.signIn("eastplain", "Password123!");
    expect((await victimSession.request("/api/me")).status).toBe(200);

    const deleteVictimRes = await eastOpsSession.json(`/api/users/${eastVictim.id}`, "DELETE");
    expect(deleteVictimRes.status).toBe(200);
    expect(await deleteVictimRes.json()).toEqual({ deleted: true, id: eastVictim.id });

    // Deleted user's active session is immediately rejected (401)
    expect((await victimSession.request("/api/me")).status).toBe(401);
  });

  it("checks every selected User before changing status, revokes Sessions and audits only changed IDs", async () => {
    const create = async (username: string) => {
      const response = await admin.json("/api/users", "POST", {
        username,
        name: username,
        email: `${username}@example.com`,
        deptId: westDeptId,
        password: "Password123!",
        roleIds: [],
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { id: string }).id;
    };
    const first = await create("batch_first");
    const second = await create("batch_second");
    const unchanged = await create("batch_unchanged");
    const firstSession = await harness.signIn("batch_first", "Password123!");
    const secondSession = await harness.signIn("batch_second", "Password123!");
    const changes: unknown[] = [];
    harness.domainEventBus.subscribe("batch-observer", ({ type }, data) => {
      if (type === "user.status_changed") changes.push(data);
    });
    const path = "/api/users/status";
    const disable = (userIds: string[], actor = admin) =>
      actor.json(path, "POST", { userIds, banned: true });
    expect((await disable([])).status).toBe(400);
    expect((await disable([second], firstSession)).status).toBe(403);
    expect((await disable([first, superAdminUserId])).status).toBe(400);
    expect((await disable([second, "nonexistent-user"])).status).toBe(404);
    for (const session of [firstSession, secondSession]) {
      expect((await session.request("/api/me")).status).toBe(200);
    }
    expect(
      (
        await admin.json(`/api/users/${unchanged}/status`, "POST", {
          banned: true,
          banReason: "保留原有原因",
        })
      ).status,
    ).toBe(200);

    expect(changes).toEqual([{ id: unchanged, username: "batch_unchanged", banned: true }]);
    changes.length = 0;
    const result = await disable([first, unchanged, second, first]);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ updatedCount: 2 });
    for (const session of [firstSession, secondSession]) {
      expect((await session.request("/api/me")).status).toBe(401);
    }
    expect(await (await admin.request(`/api/users/${unchanged}`)).json()).toMatchObject({
      banned: true,
      banReason: "保留原有原因",
    });
    const { rows } = await harness.pool.query(
      `SELECT user_id, payload FROM sys_audit_logs
       WHERE path = $1 AND status_code = 200 AND action = 'system:user:status'`,
      [path],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(superAdminUserId);
    for (const phase of ["before", "after"]) {
      expect(rows[0].payload[phase]).toHaveLength(2);
      for (const id of [first, second]) {
        expect(rows[0].payload[phase]).toContainEqual(
          expect.objectContaining({ id, banned: phase === "after" }),
        );
      }
    }
    expect(await (await disable([first, second])).json()).toEqual({ updatedCount: 0 });
    expect(changes).toHaveLength(2);
    expect(changes).toEqual(
      expect.arrayContaining([
        { id: first, username: "batch_first", banned: true },
        { id: second, username: "batch_second", banned: true },
      ]),
    );
    const enabled = await admin.json(path, "POST", { userIds: [first, second], banned: false });
    expect(await enabled.json()).toEqual({ updatedCount: 2 });
    const active = await admin.request(
      "/api/users?keyword=batch_&status=active&sortBy=username&sortOrder=asc&pageSize=1",
    );
    expect(await active.json()).toMatchObject({
      total: 2,
      items: [{ id: first, username: "batch_first", banned: false }],
    });
    const disabled = await admin.request("/api/users?keyword=batch_&status=disabled");
    expect(await disabled.json()).toMatchObject({
      total: 1,
      items: [{ id: unchanged, username: "batch_unchanged", banned: true }],
    });
    for (const id of [first, second]) {
      expect(await (await admin.request(`/api/users/${id}`)).json()).toMatchObject({
        banned: false,
      });
    }
  });
});
