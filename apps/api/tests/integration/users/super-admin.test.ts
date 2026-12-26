import { schema } from "@tenson/db";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";

describe("Last active Super Admin", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let adminId: string;
  let roleId: number;

  beforeEach(async () => {
    harness = await createApiTestHarness({ seed: true });
    adminId = harness.seeded!.superAdminUserId;
    roleId = harness.seeded!.superAdminRole.id;
    admin = await harness.signIn("admin", "Admin123!");
  });

  afterEach(async () => {
    await harness?.dispose();
  });

  async function addSuperAdmin() {
    const created = await admin.json("/api/users", "POST", {
      username: "second_admin",
      name: "Second",
      email: "second@example.test",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [roleId],
    });
    expect(created.status).toBe(201);
    return ((await created.json()) as { id: string }).id;
  }

  it("ignores disabled Users and rolls back a profile edit that removes the last Super Admin Role", async () => {
    const second = await addSuperAdmin();
    expect((await admin.json(`/api/users/${second}/status`, "POST", { banned: true })).status).toBe(
      200,
    );
    const path = `/api/users/${adminId}`;
    expect((await admin.json(path, "PATCH", { name: "Before", roleIds: [roleId] })).status).toBe(
      200,
    );
    const rejected = await admin.json(path, "PATCH", { name: "After", roleIds: [] });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ messageKey: "errors.lastSuperAdmin" });
    expect(await (await admin.request(path)).json()).toMatchObject({
      name: "Before",
      roleIds: [roleId],
    });
    expect((await admin.json(`${path}/status`, "POST", { banned: true })).status).toBe(400);
    expect((await admin.json(path, "DELETE")).status).toBe(400);
  });

  it.each(["disable", "batch disable", "delete", "remove Role"] as const)(
    "serializes concurrent attempts to %s so exactly one Super Admin remains",
    async (action) => {
      const secondId = await addSuperAdmin();
      const second = await harness.signIn("second_admin", "Password123!");
      function mutate(session: TestSession, target: string) {
        const path = `/api/users/${target}`;
        switch (action) {
          case "disable":
            return session.json(`${path}/status`, "POST", { banned: true });
          case "batch disable":
            return session.json("/api/users/status", "POST", {
              userIds: [target],
              banned: true,
            });
          case "delete":
            return session.json(path, "DELETE");
          case "remove Role":
            return session.json(path, "PATCH", { roleIds: [] });
        }
      }

      // Let both requests authenticate before either transaction can revoke the other's Session.
      const barrier = await harness.pool.connect();
      let pending: Promise<Response[]>;
      try {
        await barrier.query("BEGIN");
        await barrier.query("SELECT id FROM sys_users WHERE id = ANY($1) FOR UPDATE", [
          [adminId, secondId],
        ]);
        pending = Promise.all([mutate(admin, secondId), mutate(second, adminId)]);
        await waitForCondition(async () => {
          const { rows } = await harness.pool.query<{ waiting: number }>(
            "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
          return rows[0]?.waiting === 2;
        });
      } finally {
        await barrier.query("ROLLBACK");
        barrier.release();
      }
      const results = await pending;
      expect(results.map((response) => response.status).sort((a, b) => a - b)).toEqual([200, 409]);
      const conflict = results.find((response) => response.status === 409)!;
      expect(await conflict.json()).toMatchObject({ messageKey: "errors.lastSuperAdmin" });
      const survivor = results[0]!.ok ? admin : second;
      const activeAdmins = await harness.db
        .select({ id: schema.sysUsers.id })
        .from(schema.sysUsers)
        .innerJoin(schema.sysUserRoles, eq(schema.sysUsers.id, schema.sysUserRoles.userId))
        .where(and(eq(schema.sysUsers.banned, false), eq(schema.sysUserRoles.roleId, roleId)));
      expect(activeAdmins).toEqual([{ id: results[0]!.ok ? adminId : secondId }]);
      expect(await (await survivor.request("/api/authz/me")).json()).toMatchObject({
        isSuperAdmin: true,
      });
    },
  );
});
