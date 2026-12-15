import { schema } from "@workspace/db";
import { DATA_SCOPES, PERMISSIONS, REDACTED_VALUE } from "@workspace/shared";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";

describe("Spec 05-03 — Encrypted User Phone, Blind Index Search, Masking & Audited Reveal", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("encrypts phone at rest, supports Data-Scope-filtered blind-index search, masks list/detail responses, and audits plaintext reveal", async () => {
    const adminSession = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");

    // Create two sibling departments to verify Data Scope isolation on blind-index phone search and reveal
    const deptARes = await adminSession.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "华东大区",
      sortOrder: 10,
      status: "active",
    });
    expect(deptARes.status).toBe(201);
    const deptA = (await deptARes.json()) as { id: number };

    const deptBRes = await adminSession.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "华南大区",
      sortOrder: 20,
      status: "active",
    });
    expect(deptBRes.status).toBe(201);
    const deptB = (await deptBRes.json()) as { id: number };

    // Create Role with DEPT scope + user list ONLY (no SYSTEM_USER_VIEW_PHONE)
    const noViewPhoneRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "dept_user_reader",
      name: "部门用户只读",
      dataScope: DATA_SCOPES.DEPT,
      status: "active",
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      customDeptIds: [],
    });
    expect(noViewPhoneRoleRes.status).toBe(201);
    const noViewPhoneRole = (await noViewPhoneRoleRes.json()) as { id: number };

    // Create Role with DEPT scope + user list + SYSTEM_USER_VIEW_PHONE
    const viewPhoneRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "dept_phone_auditor",
      name: "部门手机号专员",
      dataScope: DATA_SCOPES.DEPT,
      status: "active",
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_VIEW_PHONE],
      customDeptIds: [],
    });
    expect(viewPhoneRoleRes.status).toBe(201);
    const viewPhoneRole = (await viewPhoneRoleRes.json()) as { id: number };

    const phoneA = "+8613812348888";
    const phoneB = "13998765432";

    // Create User in Dept A with phone
    const createUserARes = await adminSession.json("/api/users", "POST", {
      username: "alice_east",
      name: "爱丽丝",
      email: "alice_east@example.com",
      phone: "+86 138-1234-8888",
      password: "AlicePassword123!",
      deptId: deptA.id,
      roleIds: [noViewPhoneRole.id],
    });
    expect(createUserARes.status).toBe(201);
    const userA = (await createUserARes.json()) as {
      id: string;
      phoneMasked: string | null;
      phone?: unknown;
      phoneEncrypted?: unknown;
    };
    expect(userA.phoneMasked).toBe("+86138****8888");
    expect(userA.phone).toBeUndefined();
    expect(userA.phoneEncrypted).toBeUndefined();

    // Create Dept A auditor with SYSTEM_USER_VIEW_PHONE
    const createAuditorARes = await adminSession.json("/api/users", "POST", {
      username: "auditor_east",
      name: "华东专员",
      email: "auditor_east@example.com",
      password: "AuditorPassword123!",
      deptId: deptA.id,
      roleIds: [viewPhoneRole.id],
    });
    expect(createAuditorARes.status).toBe(201);

    // Create User in Dept B with phoneB
    const createUserBRes = await adminSession.json("/api/users", "POST", {
      username: "bob_south",
      name: "鲍勃",
      email: "bob_south@example.com",
      phone: phoneB,
      password: "BobPassword123!",
      deptId: deptB.id,
      roleIds: [noViewPhoneRole.id],
    });
    expect(createUserBRes.status).toBe(201);
    const userB = (await createUserBRes.json()) as { id: string; phoneMasked: string | null };
    expect(userB.phoneMasked).toBe("139****5432");

    // Stored values carry the context format and the active blind index version and width.
    const [rawUserA] = await harness.db
      .select({
        phoneEncrypted: schema.sysUsers.phoneEncrypted,
        phoneHash: schema.sysUsers.phoneHash,
      })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, userA.id))
      .limit(1);
    expect(rawUserA?.phoneEncrypted).toMatch(/^v1:aad1:/);
    expect(rawUserA?.phoneEncrypted).not.toContain(phoneA);
    expect(rawUserA?.phoneHash).toMatch(/^v1:16:[0-9a-f]{4}$/);
    expect(rawUserA?.phoneHash).not.toContain(phoneA);

    // 2. Blind-index exact search via both `phone` param and `keyword` param finds User A
    const searchByPhoneRes = await adminSession.request(
      `/api/users?phone=${encodeURIComponent(phoneA)}`,
    );
    expect(searchByPhoneRes.status).toBe(200);
    const searchByPhoneBody = (await searchByPhoneRes.json()) as {
      items: Array<{ id: string; phoneMasked: string | null }>;
      total: number;
    };
    expect(searchByPhoneBody.total).toBe(1);
    expect(searchByPhoneBody.items[0]?.id).toBe(userA.id);
    expect(searchByPhoneBody.items[0]?.phoneMasked).toBe("+86138****8888");

    const searchByKeywordRes = await adminSession.request(
      `/api/users?keyword=${encodeURIComponent(phoneA)}`,
    );
    expect(searchByKeywordRes.status).toBe(200);
    const searchByKeywordBody = (await searchByKeywordRes.json()) as {
      items: Array<{ id: string }>;
      total: number;
    };
    expect(searchByKeywordBody.total).toBe(1);
    expect(searchByKeywordBody.items[0]?.id).toBe(userA.id);

    // A local number stored without a calling code must not match phone searches.
    const local = await adminSession.request(`/api/users?keyword=${phoneB}`);
    expect(await local.json()).toMatchObject({ total: 0 });
    for (const invalid of [phoneB, "8888", "+1234567890123456", "+86 138-ABC-8888"]) {
      const invalidFilter = await adminSession.request(
        `/api/users?phone=${encodeURIComponent(invalid)}`,
      );
      expect(invalidFilter.status).toBe(400);
    }

    // 3. Data Scope enforcement on blind-index phone search:
    // A User in Dept B cannot find a User in Dept A by international number.
    const auditorSession = await harness.signIn("auditor_east", "AuditorPassword123!");
    const otherSession = await harness.signIn("bob_south", "BobPassword123!");
    const crossDeptSearchRes = await otherSession.request(
      `/api/users?phone=${encodeURIComponent(phoneA)}`,
    );
    expect(crossDeptSearchRes.status).toBe(200);
    const crossDeptSearchBody = (await crossDeptSearchRes.json()) as {
      items: unknown[];
      total: number;
    };
    expect(crossDeptSearchBody.total).toBe(0);

    // 4. Permission enforcement on GET /api/users/{id}/phone:
    // User without SYSTEM_USER_VIEW_PHONE receives 403
    const aliceSession = await harness.signIn("alice_east", "AlicePassword123!");
    const missingPermRevealRes = await aliceSession.request(`/api/users/${userA.id}/phone`);
    expect(missingPermRevealRes.status).toBe(403);

    // 5. Data Scope enforcement on GET /api/users/{id}/phone:
    // Dept A auditor HAS SYSTEM_USER_VIEW_PHONE, but User B is outside Dept A Data Scope -> 403
    const outOfScopeRevealRes = await auditorSession.request(`/api/users/${userB.id}/phone`);
    expect(outOfScopeRevealRes.status).toBe(403);

    // 6. Authorized plaintext reveal within Data Scope succeeds AND records Audit Log with zero plaintext phone
    const revealRes = await auditorSession.request(`/api/users/${userA.id}/phone`);
    expect(revealRes.status).toBe(200);
    const revealBody = (await revealRes.json()) as {
      id: string;
      phone: string | null;
      phoneMasked: string | null;
    };
    expect(revealBody).toEqual({
      id: userA.id,
      phone: phoneA,
      phoneMasked: "+86138****8888",
    });

    const invalidCallingCode = await adminSession.json(`/api/users/${userA.id}`, "PATCH", {
      phone: "+99913812348888",
    });
    expect(invalidCallingCode.status).toBe(400);

    // Update User A's phone and verify masked Diff & zero plaintext in sys_audit_logs
    const updatedPhoneA = "13700009999";
    const updateRes = await adminSession.json(`/api/users/${userA.id}`, "PATCH", {
      phone: updatedPhoneA,
    });
    expect(updateRes.status).toBe(200);
    const updatedUserA = (await updateRes.json()) as { phoneMasked: string | null };
    expect(updatedUserA.phoneMasked).toBe("137****9999");

    // Verify sys_audit_logs recorded system:user:view-phone & system:user:update with ZERO plaintext phone!
    const auditRows = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .orderBy(desc(schema.sysAuditLogs.id));

    const serializedAudit = JSON.stringify(auditRows);
    expect(serializedAudit).not.toContain(phoneA);
    expect(serializedAudit).not.toContain(phoneB);
    expect(serializedAudit).not.toContain(updatedPhoneA);

    const viewPhoneLog = auditRows.find(
      (row) => row.action === "system:user:view-phone" && row.statusCode === 200,
    );
    expect(viewPhoneLog).toBeDefined();
    expect(viewPhoneLog?.payload?.meta).toEqual({
      targetUserId: userA.id,
      phoneMasked: "+86138****8888",
    });

    const userUpdateLog = auditRows.find(
      (row) => row.action === "system:user:update" && row.statusCode === 200,
    );
    expect((userUpdateLog?.payload?.request as { phone?: string })?.phone).toBe(REDACTED_VALUE);
    expect((userUpdateLog?.payload?.before as { phoneMasked?: string })?.phoneMasked).toBe(
      "+86138****8888",
    );
    expect((userUpdateLog?.payload?.after as { phoneMasked?: string })?.phoneMasked).toBe(
      "137****9999",
    );

    // Clear phone via PATCH { phone: null }
    const clearRes = await adminSession.json(`/api/users/${userA.id}`, "PATCH", { phone: null });
    expect(clearRes.status).toBe(200);
    const cleared = (await clearRes.json()) as { phoneMasked: string | null };
    expect(cleared.phoneMasked).toBeNull();
  });
});
