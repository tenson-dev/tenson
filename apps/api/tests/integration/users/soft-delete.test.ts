import { randomUUID } from "node:crypto";

import { schema } from "@workspace/db";
import { FILE_BIZ_TYPES, FILE_STATUSES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";
import { writeNoticeUrl } from "../../support/notices";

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

  it("distinguishes an archived historical Notice reader from a recreated User with identical username, email, and name", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const suffix = randomUUID().slice(0, 8);
    const username = `reader_${suffix}`;
    const email = `reader_${suffix}@example.com`;
    const displayName = `Same Name ${suffix}`;
    const password = "Reader123!";

    const createNoticeRes = await admin.json("/api/notices", "POST", {
      title: `Policy ${suffix}`,
      noticeType: "notice",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Please read." }] }],
      },
    });
    expect(createNoticeRes.status).toBe(201);
    const notice = (await createNoticeRes.json()) as {
      id: number;
      updatedAt: string;
      publicationNumber: number;
    };

    const publishRes = await admin.json(writeNoticeUrl(notice, "publish"), "POST");
    expect(publishRes.status).toBe(200);
    const published = (await publishRes.json()) as { id: number; publicationNumber: number };

    const firstUserRes = await admin.json("/api/users", "POST", {
      username,
      name: displayName,
      email,
      password,
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(firstUserRes.status).toBe(201);
    const firstUser = (await firstUserRes.json()) as { id: string };

    const firstSession = await harness.signIn(username, password);
    expect(
      (
        await firstSession.json(`/api/notices/inbox/${published.id}/read`, "POST", {
          publicationNumber: published.publicationNumber,
        })
      ).status,
    ).toBe(200);

    // Archive first User, then recreate a second User with identical username, email, and display name.
    expect((await admin.request(`/api/users/${firstUser.id}`, { method: "DELETE" })).status).toBe(
      200,
    );

    const secondUserRes = await admin.json("/api/users", "POST", {
      username,
      name: displayName,
      email,
      password,
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(secondUserRes.status).toBe(201);
    const secondUser = (await secondUserRes.json()) as { id: string };
    expect(secondUser.id).not.toBe(firstUser.id);

    const secondSession = await harness.signIn(username, password);
    expect(
      (
        await secondSession.json(`/api/notices/inbox/${published.id}/read`, "POST", {
          publicationNumber: published.publicationNumber,
        })
      ).status,
    ).toBe(200);

    const readersRes = await admin.request(
      `/api/notices/${published.id}/readers?publicationNumber=${published.publicationNumber}`,
    );
    expect(readersRes.status).toBe(200);
    const readersBody = (await readersRes.json()) as {
      items: Array<{ userId: string; username: string; name: string; userArchived: boolean }>;
    };

    const firstReceipt = readersBody.items.find((item) => item.userId === firstUser.id);
    const secondReceipt = readersBody.items.find((item) => item.userId === secondUser.id);
    expect(firstReceipt).toMatchObject({
      userId: firstUser.id,
      username,
      name: displayName,
      userArchived: true,
    });
    expect(secondReceipt).toMatchObject({
      userId: secondUser.id,
      username,
      name: displayName,
      userArchived: false,
    });
  });

  it("returns distinct 409 domain errors when deleting a Department with only an archived User, only a File, or only an Attachment Example", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const suffix = randomUUID().slice(0, 8);

    const createDept = async (label: string) => {
      const res = await admin.json("/api/departments", "POST", {
        parentId: harness.seeded!.rootDepartment.id,
        name: `${label} ${suffix}`,
        sortOrder: 20,
        status: "active",
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: number }).id;
    };

    // 1. Department with ONLY an archived User -> errors.departmentHasArchivedUsers
    const archivedUserDeptId = await createDept("Archived User Only");
    const uRes = await admin.json("/api/users", "POST", {
      username: `arch_only_${suffix}`,
      name: "Archived Only",
      email: `arch_only_${suffix}@example.com`,
      password: "Password123!",
      deptId: archivedUserDeptId,
      roleIds: [],
    });
    expect(uRes.status).toBe(201);
    const uId = ((await uRes.json()) as { id: string }).id;
    expect((await admin.request(`/api/users/${uId}`, { method: "DELETE" })).status).toBe(200);

    const delArchivedDept = await admin.request(`/api/departments/${archivedUserDeptId}`, {
      method: "DELETE",
    });
    expect(delArchivedDept.status).toBe(409);
    expect(await delArchivedDept.json()).toMatchObject({
      messageKey: "errors.departmentHasArchivedUsers",
    });

    // 2. Department with ONLY a File -> errors.departmentHasFiles
    const fileOnlyDeptId = await createDept("File Only");
    await harness.db.insert(schema.sysFiles).values({
      objectKey: `test/file-only-${suffix}.txt`,
      originalName: `file-only-${suffix}.txt`,
      mimeType: "text/plain",
      sizeBytes: 12,
      bizType: FILE_BIZ_TYPES.STANDALONE,
      status: FILE_STATUSES.READY,
      deptId: fileOnlyDeptId,
      createdBy: harness.seeded!.superAdminUserId,
    });
    const delFileDept = await admin.request(`/api/departments/${fileOnlyDeptId}`, {
      method: "DELETE",
    });
    expect(delFileDept.status).toBe(409);
    expect(await delFileDept.json()).toMatchObject({
      messageKey: "errors.departmentHasFiles",
    });

    // 3. Department with ONLY an Attachment Example record -> errors.departmentHasRecords
    const recordOnlyDeptId = await createDept("Record Only");
    await harness.db.insert(schema.attachmentExamples).values({
      recordNo: `REC-${suffix}`,
      deptId: recordOnlyDeptId,
      createdBy: harness.seeded!.superAdminUserId,
    });
    const delRecordDept = await admin.request(`/api/departments/${recordOnlyDeptId}`, {
      method: "DELETE",
    });
    expect(delRecordDept.status).toBe(409);
    expect(await delRecordDept.json()).toMatchObject({
      messageKey: "errors.departmentHasRecords",
    });
  });
});
