import { randomUUID } from "node:crypto";

import { schema } from "@workspace/db";
import { FILE_BIZ_TYPES, FILE_STATUSES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";

describe("User soft-delete archival and Department reference pre-checks", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("archives a User who owns Files and Export Jobs, revokes Sessions, flags historical logs, and allows reusing username/email", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const suffix = randomUUID().slice(0, 8);
    const username = `offboard_${suffix}`;
    const email = `offboard_${suffix}@example.com`;
    const initialPassword = "Offboard123!";

    const deptRes = await admin.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: `Offboard Dept ${suffix}`,
      sortOrder: 10,
      status: "active",
    });
    expect(deptRes.status).toBe(201);
    const dept = (await deptRes.json()) as { id: number };

    const createRes = await admin.json("/api/users", "POST", {
      username,
      name: "Departing Employee",
      email,
      password: initialPassword,
      deptId: dept.id,
      roleIds: [],
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string };

    // Sign in as the departing User so an active Session and Login Log exist.
    const departingClient = await harness.signIn(username, initialPassword);
    expect((await departingClient.request("/api/me")).status).toBe(200);

    // Attach RESTRICT-constrained File and Export Job rows owned by the departing User.
    const [storedFile] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: `test/offboard-${suffix}.txt`,
        originalName: `handover-${suffix}.txt`,
        mimeType: "text/plain",
        sizeBytes: 42,
        bizType: FILE_BIZ_TYPES.STANDALONE,
        status: FILE_STATUSES.READY,
        deptId: dept.id,
        createdBy: created.id,
      })
      .returning({ id: schema.sysFiles.id });

    await harness.db.insert(schema.sysExportJobs).values({
      bizType: "users",
      fileName: `export-${suffix}.xlsx`,
      status: "completed",
      totalRows: 1,
      fileId: storedFile!.id,
      createdBy: created.id,
    });

    // Soft-delete / archive succeeds without 409 ON DELETE RESTRICT failure.
    const deleteRes = await admin.request(`/api/users/${created.id}`, { method: "DELETE" });
    expect(deleteRes.status).toBe(200);

    // Existing Session is revoked immediately, User cannot sign in, and GET /api/users hides archived User.
    expect((await departingClient.request("/api/me")).status).toBe(401);
    const blockedSignIn = await harness.app.request("/api/auth/sign-in", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({ username, password: initialPassword }),
    });
    expect(blockedSignIn.status).toBe(401);
    expect((await admin.request(`/api/users/${created.id}`)).status).toBe(404);

    // Historical File and Login Log remain intact and mark the User as archived.
    const fileDetailRes = await admin.request(`/api/files/${storedFile!.id}`);
    expect(fileDetailRes.status).toBe(200);
    const fileDetail = (await fileDetailRes.json()) as {
      uploaderName: string;
      uploaderArchived: boolean;
    };
    expect(fileDetail.uploaderName).toBe("Departing Employee");
    expect(fileDetail.uploaderArchived).toBe(true);

    const loginLogsRes = await admin.request(
      `/api/logs/login?keyword=${encodeURIComponent(username)}&status=success`,
    );
    expect(loginLogsRes.status).toBe(200);
    const loginLogs = (await loginLogsRes.json()) as {
      items: Array<{ userId: string | null; userArchived: boolean }>;
    };
    expect(loginLogs.items.some((item) => item.userId === created.id && item.userArchived)).toBe(
      true,
    );

    // Department still referenced by archived User / Files rejects deletion with a clear 409 conflict.
    const deleteDeptRes = await admin.request(`/api/departments/${dept.id}`, {
      method: "DELETE",
    });
    expect(deleteDeptRes.status).toBe(409);

    // A new active User can reuse the archived User's username and email (even mixed case).
    const recreateRes = await admin.json("/api/users", "POST", {
      username: username.toUpperCase(),
      name: "New Hire",
      email: email.toUpperCase(),
      password: "NewHire123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(recreateRes.status).toBe(201);
    const recreated = (await recreateRes.json()) as { id: string; username: string; email: string };
    expect(recreated.id).not.toBe(created.id);
    expect(recreated.username).toBe(username);
    expect(recreated.email).toBe(email);

    // New User can sign in cleanly while the archived row stays intact in PostgreSQL.
    const newHireClient = await harness.signIn(username, "NewHire123!");
    expect((await newHireClient.request("/api/me")).status).toBe(200);

    const [archivedRow] = await harness.db
      .select({ deletedAt: schema.sysUsers.deletedAt })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, created.id));
    expect(archivedRow?.deletedAt).toBeInstanceOf(Date);
  });
});
