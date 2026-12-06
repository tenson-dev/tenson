import { schema } from "@workspace/db";
import {
  DATA_SCOPES,
  parseRealtimeEvent,
  PERMISSIONS,
  REALTIME_EVENT_TYPES,
  SESSION_REVOKE_REASONS,
} from "@workspace/shared";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ApiTestHarness, createApiTestHarness } from "./test-utils/harness";

async function readNextSseEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  expectedEvent: string,
  timeoutMs = 5_000,
): Promise<{ event: string; data: string }> {
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const idx = buffer.indexOf("\n\n");
    if (idx !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = "";
      let data = "";
      for (const rawLine of block.split("\n")) {
        const line = rawLine.replace(/\r$/, "");
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:"))
          data = data ? `${data}\n${line.slice(5).trimStart()}` : line.slice(5).trimStart();
      }
      if (event === expectedEvent) {
        return { event, data };
      }
      continue;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`Timed out waiting for SSE event ${expectedEvent}`);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const chunk = await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Timed out reading SSE")), remaining);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    if (chunk.done) throw new Error("SSE stream closed unexpectedly");
    buffer += decoder.decode(chunk.value, { stream: true });
  }
}

describe("Spec 06-02 — Online Sessions monitor, Data Scope anti-escalation & SSE force revoke", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("enforces Data Scope & anti-escalation, revokes Sessions immediately, writes Audit Log, and pushes session.revoked via SSE", async () => {
    const admin = await harness.signIn("admin", "Admin123!");

    // Create Dept A (with child Dept A1) and sibling Dept B
    const deptARes = await admin.json("/api/departments", "POST", {
      name: "在线监控A部",
      parentId: harness.seeded!.rootDepartment.id,
      sortOrder: 1,
      status: "active",
    });
    expect(deptARes.status).toBe(201);
    const deptA = (await deptARes.json()) as { id: number };

    const deptA1Res = await admin.json("/api/departments", "POST", {
      name: "在线监控A1子部",
      parentId: deptA.id,
      sortOrder: 1,
      status: "active",
    });
    expect(deptA1Res.status).toBe(201);
    const deptA1 = (await deptA1Res.json()) as { id: number };

    const deptBRes = await admin.json("/api/departments", "POST", {
      name: "在线监控B部",
      parentId: harness.seeded!.rootDepartment.id,
      sortOrder: 2,
      status: "active",
    });
    expect(deptBRes.status).toBe(201);
    const deptB = (await deptBRes.json()) as { id: number };

    // Create a DEPT_AND_CHILD-scoped online monitor Role
    const roleRes = await admin.json("/api/roles", "POST", {
      name: "部门会话管理员",
      code: "dept_session_mgr",
      dataScope: DATA_SCOPES.DEPT_AND_CHILD,
      status: "active",
      permissionCodes: [PERMISSIONS.MONITOR_ONLINE_LIST, PERMISSIONS.MONITOR_ONLINE_REVOKE],
      customDeptIds: [],
    });
    expect(roleRes.status).toBe(201);
    const deptRole = (await roleRes.json()) as { id: number };

    // Create Users: deptMgrA (Dept A), memberA (Dept A1 child), memberB (Dept B)
    const createUser = async (username: string, deptId: number, roleIds: number[]) => {
      const res = await admin.json("/api/users", "POST", {
        username,
        name: username,
        email: `${username}@example.com`,
        password: "Password123!",
        deptId,
        roleIds,
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string };
    };

    await createUser("dept_mgr_a", deptA.id, [deptRole.id]);
    const memberA = await createUser("member_a", deptA1.id, []);
    const memberB = await createUser("member_b", deptB.id, []);

    const mgrASession = await harness.signIn("dept_mgr_a", "Password123!");
    const memberASession = await harness.signIn("member_a", "Password123!");
    const memberBSession = await harness.signIn("member_b", "Password123!");

    // 1. Unprivileged User without monitor:online:list gets 403
    expect((await memberASession.request("/api/monitor/online")).status).toBe(403);

    // 2. Super Admin sees all active Sessions (never leaking raw token)
    const adminListRes = await admin.request("/api/monitor/online?page=1&pageSize=20");
    expect(adminListRes.status).toBe(200);
    const adminList = (await adminListRes.json()) as {
      items: Array<{
        sessionId: string;
        userId: string;
        username: string | null;
        isSuperAdmin: boolean;
        isCurrentSession: boolean;
        token?: string;
      }>;
      total: number;
    };
    expect(adminList.total).toBeGreaterThanOrEqual(4);
    expect(adminList.items.every((item) => item.token === undefined)).toBe(true);

    const adminSelfRow = adminList.items.find((item) => item.username === "admin")!;
    const memberARow = adminList.items.find((item) => item.username === "member_a")!;
    const memberBRow = adminList.items.find((item) => item.username === "member_b")!;
    expect(adminSelfRow.isSuperAdmin).toBe(true);
    expect(adminSelfRow.isCurrentSession).toBe(true);
    expect(memberARow).toBeDefined();
    expect(memberBRow).toBeDefined();

    // 3. DEPT_AND_CHILD-scoped manager sees Dept A & child Dept A1 sessions, NOT Dept B or root Super Admin
    const mgrListRes = await mgrASession.request("/api/monitor/online");
    expect(mgrListRes.status).toBe(200);
    const mgrList = (await mgrListRes.json()) as { items: Array<{ username: string | null }> };
    const mgrUsernames = mgrList.items.map((item) => item.username);
    expect(mgrUsernames).toContain("dept_mgr_a");
    expect(mgrUsernames).toContain("member_a");
    expect(mgrUsernames).not.toContain("member_b");
    expect(mgrUsernames).not.toContain("admin");

    // 3b. Keyword & deptId subtree filters
    const keywordRes = await admin.request("/api/monitor/online?keyword=member_a");
    expect(keywordRes.status).toBe(200);
    const keywordBody = (await keywordRes.json()) as { items: Array<{ username: string | null }> };
    expect(keywordBody.items.map((item) => item.username)).toEqual(["member_a"]);

    const subtreeRes = await admin.request(`/api/monitor/online?deptId=${deptA.id}`);
    expect(subtreeRes.status).toBe(200);
    const subtreeBody = (await subtreeRes.json()) as { items: Array<{ username: string | null }> };
    const subtreeUsernames = subtreeBody.items.map((item) => item.username);
    expect(subtreeUsernames).toContain("dept_mgr_a");
    expect(subtreeUsernames).toContain("member_a");
    expect(subtreeUsernames).not.toContain("member_b");

    // 3c. Super Admin impersonating in-scope memberA: impersonatedOnly filter works AND
    //     non-Super-Admin is blocked (403) from revoking BOTH that single Session AND all of memberA's Sessions
    const adminImpersonating = await harness.signIn("admin", "Admin123!");
    const impStartRes = await adminImpersonating.json(
      `/api/users/${memberA.id}/impersonate`,
      "POST",
    );
    expect(impStartRes.status).toBe(200);
    adminImpersonating.applyResponse(impStartRes);

    const impOnlyRes = await admin.request("/api/monitor/online?impersonatedOnly=true");
    expect(impOnlyRes.status).toBe(200);
    const impOnlyBody = (await impOnlyRes.json()) as {
      items: Array<{ sessionId: string; userId: string; impersonatedBy: string | null }>;
    };
    const superAdminImpRow = impOnlyBody.items.find((item) => item.userId === memberA.id)!;
    expect(superAdminImpRow).toBeDefined();
    expect(superAdminImpRow.impersonatedBy).toBeTruthy();

    // Non-Super-Admin cannot kick Super-Admin-initiated Impersonation Session individually OR via bulk user revoke
    expect(
      (
        await mgrASession.json(
          `/api/monitor/online/sessions/${superAdminImpRow.sessionId}`,
          "DELETE",
        )
      ).status,
    ).toBe(403);
    expect(
      (await mgrASession.json(`/api/monitor/online/users/${memberA.id}/sessions`, "DELETE")).status,
    ).toBe(403);

    // Stop Super Admin impersonation cleanly before continuing
    const stopImpRes = await adminImpersonating.json("/api/sessions/stop-impersonating", "POST");
    expect(stopImpRes.status).toBe(200);

    // 4. Anti-escalation & Data Scope blocks:
    //    - Non-Super Admin cannot revoke Super Admin Session -> 403
    expect(
      (await mgrASession.json(`/api/monitor/online/sessions/${adminSelfRow.sessionId}`, "DELETE"))
        .status,
    ).toBe(403);
    //    - Dept A manager cannot revoke Dept B User Session -> 403
    expect(
      (await mgrASession.json(`/api/monitor/online/sessions/${memberBRow.sessionId}`, "DELETE"))
        .status,
    ).toBe(403);
    //    - Cannot revoke own current Session -> 400
    expect(
      (await admin.json(`/api/monitor/online/sessions/${adminSelfRow.sessionId}`, "DELETE")).status,
    ).toBe(400);

    // 5. Connect memberA to SSE stream, then Dept A manager force-revokes memberA's Session
    const abortController = new AbortController();
    const sseRes = await memberASession.request("/api/events/stream", {
      signal: abortController.signal,
    });
    expect(sseRes.status).toBe(200);
    const sseReader = sseRes.body!.getReader();

    try {
      await readNextSseEvent(sseReader, REALTIME_EVENT_TYPES.CONNECTED);

      const revokeRes = await mgrASession.json(
        `/api/monitor/online/sessions/${memberARow.sessionId}`,
        "DELETE",
      );
      expect(revokeRes.status).toBe(200);
      expect(await revokeRes.json()).toEqual({
        revoked: true,
        sessionId: memberARow.sessionId,
        userId: memberA.id,
      });

      // Target SSE stream receives session.revoked immediately
      const revokedFrame = await readNextSseEvent(sseReader, REALTIME_EVENT_TYPES.SESSION_REVOKED);
      expect(parseRealtimeEvent(revokedFrame.event, revokedFrame.data)).toMatchObject({
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: SESSION_REVOKE_REASONS.SESSION_REVOKED,
          sessionId: memberARow.sessionId,
          userId: memberA.id,
        },
      });
    } finally {
      abortController.abort();
      await sseReader.cancel().catch(() => undefined);
    }

    // Target Session is immediately invalidated (401 on next API request)
    expect((await memberASession.request("/api/me")).status).toBe(401);

    // Audit Log recorded the revocation without leaking token
    const auditRows = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "monitor:online:revoke-session"))
      .orderBy(desc(schema.sysAuditLogs.id))
      .limit(1);
    expect(auditRows.length).toBe(1);
    expect(auditRows[0]!.statusCode).toBe(200);
    expect(JSON.stringify(auditRows[0]!.payload)).not.toContain("token");

    // 6. Super Admin revokes all Sessions of memberB
    const memberBSession2 = await harness.signIn("member_b", "Password123!");
    const revokeAllRes = await admin.json(
      `/api/monitor/online/users/${memberB.id}/sessions`,
      "DELETE",
    );
    expect(revokeAllRes.status).toBe(200);
    const revokeAllBody = (await revokeAllRes.json()) as {
      revoked: boolean;
      userId: string;
      revokedCount: number;
    };
    expect(revokeAllBody.revoked).toBe(true);
    expect(revokeAllBody.revokedCount).toBeGreaterThanOrEqual(2);
    expect((await memberBSession.request("/api/me")).status).toBe(401);
    expect((await memberBSession2.request("/api/me")).status).toBe(401);
  });
});
