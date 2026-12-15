import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { schema } from "@workspace/db";
import { attachmentExamples } from "@workspace/db/examples";
import { DATA_SCOPES, FILE_BIZ_TYPES, FILE_STATUSES, PERMISSIONS } from "@workspace/shared";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { authzSnapshotKey } from "../../../src/modules/authz/service";
import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";
import { writeNoticeUrl } from "../../support/notices";

describe("User soft-delete archival and Department reference pre-checks", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true, enableDemoModules: true });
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
    await harness.db.insert(attachmentExamples).values({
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

  it("rejects an incomplete cached Authorization Snapshot missing deptPath without throwing 500", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const suffix = randomUUID().slice(0, 8);
    const [listPerm] = await harness.db
      .select({ id: schema.sysPermissions.id })
      .from(schema.sysPermissions)
      .where(inArray(schema.sysPermissions.code, [PERMISSIONS.SYSTEM_USER_LIST]));
    expect(listPerm).toBeDefined();

    const [role] = await harness.db
      .insert(schema.sysRoles)
      .values({
        code: `subtree_reader_${suffix}`,
        name: `Subtree Reader ${suffix}`,
        dataScope: DATA_SCOPES.DEPT_AND_CHILD,
      })
      .returning();
    await harness.db.insert(schema.sysRolePermissions).values({
      roleId: role!.id,
      permissionId: listPerm!.id,
    });

    const username = `snap_user_${suffix}`;
    const createRes = await admin.json("/api/users", "POST", {
      username,
      name: "Snapshot User",
      email: `${username}@example.com`,
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [role!.id],
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string };

    const session = await harness.signIn(username, "Password123!");
    const baseline = await session.request("/api/users");
    expect(baseline.status).toBe(200);

    // Strip `deptPath` from the cached Authorization Snapshot in Redis so it becomes undefined.
    const cacheKey = authzSnapshotKey(created.id);
    const cachedRaw = await harness.redis.get(cacheKey);
    expect(cachedRaw).toBeTruthy();
    const corrupted = JSON.parse(cachedRaw!) as {
      generation: string;
      value: Record<string, unknown>;
    };
    delete corrupted.value.deptPath;
    await harness.redis.set(cacheKey, JSON.stringify(corrupted), "EX", 300);

    // Next request must reject the incomplete snapshot cleanly (reload authoritative snapshot, never 500).
    const afterCorrupt = await session.request("/api/users");
    expect(afterCorrupt.status).toBe(200);
    const healedRaw = await harness.redis.get(cacheKey);
    expect((JSON.parse(healedRaw!) as { value: Record<string, unknown> }).value).toHaveProperty(
      "deptPath",
    );
  });

  it("returns 409 errors.departmentHasFiles on the very first request when a File is concurrently inserted into an empty Department", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const suffix = randomUUID().slice(0, 8);
    const deptRes = await admin.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: `Concurrent File Dept ${suffix}`,
      sortOrder: 30,
      status: "active",
    });
    expect(deptRes.status).toBe(201);
    const { id: deptId } = (await deptRes.json()) as { id: number };

    const writer = await harness.pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query(
        `INSERT INTO sys_files (object_key, original_name, mime_type, size_bytes, biz_type, status, dept_id, created_by)
         VALUES ($1, $2, 'text/plain', 16, $3, $4, $5, $6)`,
        [
          `test/concurrent-${suffix}.txt`,
          `concurrent-${suffix}.txt`,
          FILE_BIZ_TYPES.STANDALONE,
          FILE_STATUSES.READY,
          deptId,
          harness.seeded!.superAdminUserId,
        ],
      );

      // Start DELETE concurrently; it must block on the Department row lock until TX A commits.
      const deletePromise = admin.request(`/api/departments/${deptId}`, { method: "DELETE" });

      for (let i = 0; i < 40; i += 1) {
        const waitCheck = await harness.pool.query<{ waiting: string }>(
          `SELECT count(*)::text AS waiting
           FROM pg_stat_activity
           WHERE datname = current_database()
             AND wait_event_type = 'Lock'
             AND query ILIKE '%sys_departments%'`,
        );
        if (Number(waitCheck.rows[0]?.waiting ?? 0) > 0) {
          break;
        }
        await delay(25);
      }

      await writer.query("COMMIT");
      const firstResponse = await deletePromise;
      expect(firstResponse.status).toBe(409);
      expect(await firstResponse.json()).toMatchObject({
        messageKey: "errors.departmentHasFiles",
      });
    } finally {
      await writer.query("ROLLBACK").catch(() => undefined);
      writer.release();
    }
  });

  it("exposes archived indicators across attachment candidates, notices/inbox, configs/settings, jobs, and IP keyword searches after archival and recreation", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const suffix = randomUUID().slice(0, 8);
    const username = `hist_${suffix}`;
    const email = `${username}@example.com`;
    const displayName = `历史同名用户 ${suffix}`;
    const password = "HistoryUser123!";

    const createRes = await admin.json("/api/users", "POST", {
      username,
      name: displayName,
      email,
      password,
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [harness.seeded!.superAdminRole.id],
    });
    expect(createRes.status).toBe(201);
    const firstUser = (await createRes.json()) as { id: string };

    // Sign in with an IPv4 address so inet IP keyword search ("192") is exercised on logs & online monitor.
    const firstSession = await harness.signIn(username, password, {
      ip: "192.168.10.42",
    });

    // 1. Standalone File candidate owned by firstUser
    await harness.db.insert(schema.sysFiles).values({
      objectKey: `test/candidate-${suffix}.pdf`,
      originalName: `candidate-${suffix}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 32,
      bizType: FILE_BIZ_TYPES.STANDALONE,
      status: FILE_STATUSES.READY,
      deptId: harness.seeded!.rootDepartment.id,
      createdBy: firstUser.id,
    });

    // 2. Published Notice created & published by firstUser (visible in admin list & inbox)
    const createNoticeRes = await firstSession.json("/api/notices", "POST", {
      title: `历史公告 ${suffix}`,
      noticeType: "notice",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "历史公告正文" }] }],
      },
    });
    expect(createNoticeRes.status).toBe(201);
    const createdNotice = (await createNoticeRes.json()) as { id: number; updatedAt: string };
    const publishRes = await firstSession.request(writeNoticeUrl(createdNotice, "publish"), {
      method: "POST",
    });
    expect(publishRes.status).toBe(200);

    // 3. System Config & managed System Setting updated by firstUser
    const configKey = `custom.history_${suffix}`;
    const createConfigRes = await firstSession.json("/api/configs", "POST", {
      configKey,
      name: `历史参数 ${suffix}`,
      configValue: "v1",
      isBuiltin: false,
    });
    expect(createConfigRes.status).toBe(201);
    const settingPatchRes = await firstSession.json("/api/settings/general", "PATCH", {
      "sys.name": `历史站点 ${suffix}`,
    });
    expect(settingPatchRes.status).toBe(200);

    // 4. Scheduled Job created by firstUser
    const createJobRes = await firstSession.json("/api/monitor/jobs", "POST", {
      name: `历史任务 ${suffix}`,
      jobGroup: "maintenance",
      handlerKey: "system.health-check",
      cronExpression: "0 0 * * *",
      status: "paused",
      retryAttempts: 1,
    });
    expect(createJobRes.status).toBe(201);

    // Archive firstUser and recreate an active User with identical username, email, and name.
    expect((await admin.request(`/api/users/${firstUser.id}`, { method: "DELETE" })).status).toBe(
      200,
    );
    const recreateRes = await admin.json("/api/users", "POST", {
      username,
      name: displayName,
      email,
      password,
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(recreateRes.status).toBe(201);
    const recreatedUser = (await recreateRes.json()) as { id: string };
    expect(recreatedUser.id).not.toBe(firstUser.id);

    // Active User listing returns ONLY the recreated ID.
    const usersListRes = await admin.request(`/api/users?keyword=${username}`);
    expect(usersListRes.status).toBe(200);
    const usersList = (await usersListRes.json()) as { items: Array<{ id: string }> };
    expect(usersList.items.map((item) => item.id)).toEqual([recreatedUser.id]);

    // Attachment candidates flag uploaderArchived=true
    const candRes = await admin.request(
      `/api/attachment-examples/body/candidates?keyword=candidate-${suffix}`,
    );
    expect(candRes.status).toBe(200);
    const candBody = (await candRes.json()) as {
      items: Array<{ originalName: string; uploaderName: string; uploaderArchived: boolean }>;
    };
    expect(candBody.items[0]).toMatchObject({
      originalName: `candidate-${suffix}.pdf`,
      uploaderName: displayName,
      uploaderArchived: true,
    });

    // Notices admin list & inbox list/detail flag createdByArchived & publishedByArchived
    const noticesRes = await admin.request(`/api/notices?keyword=历史公告 ${suffix}`);
    expect(noticesRes.status).toBe(200);
    const noticesBody = (await noticesRes.json()) as {
      items: Array<{
        id: number;
        createdByArchived: boolean;
        publishedByArchived: boolean;
        revokedByArchived: boolean;
      }>;
    };
    expect(noticesBody.items[0]).toMatchObject({
      id: createdNotice.id,
      createdByArchived: true,
      publishedByArchived: true,
      revokedByArchived: false,
    });

    const inboxRes = await admin.request(`/api/notices/inbox?keyword=历史公告 ${suffix}`);
    expect(inboxRes.status).toBe(200);
    const inboxBody = (await inboxRes.json()) as {
      items: Array<{ id: number; publishedByName: string | null; publishedByArchived: boolean }>;
    };
    expect(inboxBody.items[0]).toMatchObject({
      id: createdNotice.id,
      publishedByName: displayName,
      publishedByArchived: true,
    });

    const inboxDetailRes = await admin.request(`/api/notices/inbox/${createdNotice.id}`);
    expect(inboxDetailRes.status).toBe(200);
    expect(await inboxDetailRes.json()).toMatchObject({
      id: createdNotice.id,
      publishedByName: displayName,
      publishedByArchived: true,
    });

    // Configs & Settings flag updatedByArchived=true
    const configsRes = await admin.request(`/api/configs?keyword=${configKey}`);
    expect(configsRes.status).toBe(200);
    const configsBody = (await configsRes.json()) as {
      items: Array<{ configKey: string; updatedByName: string | null; updatedByArchived: boolean }>;
    };
    expect(configsBody.items[0]).toMatchObject({
      configKey,
      updatedByName: displayName,
      updatedByArchived: true,
    });

    const settingsRes = await admin.request("/api/settings");
    expect(settingsRes.status).toBe(200);
    const settingsBody = (await settingsRes.json()) as {
      groups: Array<{
        id: string;
        items: Array<{ key: string; updatedByName: string | null; updatedByArchived: boolean }>;
      }>;
    };
    const siteNameItem = settingsBody.groups
      .find((group) => group.id === "general")
      ?.items.find((item) => item.key === "sys.name");
    expect(siteNameItem).toMatchObject({
      key: "sys.name",
      updatedByName: displayName,
      updatedByArchived: true,
    });

    // Scheduled Jobs flag createdByArchived=true
    const jobsRes = await admin.request(`/api/monitor/jobs?keyword=历史任务 ${suffix}`);
    expect(jobsRes.status).toBe(200);
    const jobsBody = (await jobsRes.json()) as {
      items: Array<{ name: string; createdByName: string | null; createdByArchived: boolean }>;
    };
    expect(jobsBody.items[0]).toMatchObject({
      name: `历史任务 ${suffix}`,
      createdByName: displayName,
      createdByArchived: true,
    });

    // Archived User is also marked banned=true (so pre-soft-delete replicas reject sign-in during rolling
    // upgrade) and blocked at the PostgreSQL trigger layer from receiving any new Session rows.
    const archivedRow = await harness.pool.query<{ deleted_at: Date | null; banned: boolean }>(
      `SELECT deleted_at, banned FROM sys_users WHERE id = $1`,
      [firstUser.id],
    );
    expect(archivedRow.rows[0]?.deleted_at).toBeInstanceOf(Date);
    expect(archivedRow.rows[0]?.banned).toBe(true);
    await expect(
      harness.pool.query(
        `INSERT INTO sys_sessions (id, token_hash, user_id, expires_at)
         VALUES ('sess-archived-blocked', 'hash-archived-blocked', $1, now() + interval '1 day')`,
        [firstUser.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      harness.pool.query(`DELETE FROM sys_users WHERE id = $1`, [firstUser.id]),
    ).rejects.toMatchObject({ code: "23514" });

    // IP keyword search on inet columns works cleanly in both login logs & online monitor.
    const loginLogsIpRes = await admin.request("/api/logs/login?keyword=192");
    expect(loginLogsIpRes.status).toBe(200);
    const onlineIpRes = await admin.request("/api/monitor/online?keyword=192");
    expect(onlineIpRes.status).toBe(200);
  });
});
