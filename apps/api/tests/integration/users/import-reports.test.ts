import { migrateDatabase, schema } from "@workspace/db";
import { migrateTestDatabaseThrough } from "@workspace/db/testing";
import {
  DATA_SCOPES,
  type ImportValidationFailure,
  PERMISSIONS,
  XLSX_MIME_TYPE,
} from "@workspace/shared";
import { exportRetentionDaysSetting } from "@workspace/shared/settings";
import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { expect, it } from "vitest";

import { createApiTestHarness, type TestSession } from "../../support/harness";
import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";
import { seedPreSoftDeleteSystem } from "../../support/legacy-seed";

function reportPath(id: number) {
  return `/api/users/import/error-reports/${id}/download-url`;
}

async function expectDenied(session: TestSession, id: number, status: number) {
  const response = await session.request(reportPath(id));
  expect(response.status).toBe(status);
  expect(await response.json()).not.toHaveProperty("downloadUrl");
}

async function duplicateUsernameForm(username: string, deptId: number) {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("input").addRows([
    ["username", "name", "email", "password", "phone", "dept"],
    [
      username,
      "Private User",
      "unavailable@example.test",
      "Hidden123!",
      "+8613812345678",
      String(deptId),
    ],
  ]);
  const form = new FormData();
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  form.append("file", new File([bytes], "private.xlsx", { type: XLSX_MIME_TYPE }));
  return form;
}

it("does not turn a database failure publishing the report into a validation response", async () => {
  const storage = createInMemoryObjectStorageClient();
  const harness = await createApiTestHarness({
    seed: true,
    enableDemoModules: true,
    objectStorage: storage,
  });
  try {
    const admin = await harness.signIn("admin", "Admin123!");
    await harness.pool.query(`
      ALTER TABLE sys_files ADD CONSTRAINT simulate_publication_failure
      CHECK (biz_type <> 'import_error_report' OR status <> 'ready')
    `);
    const response = await admin.request("/api/users/import", {
      method: "POST",
      body: await duplicateUsernameForm("admin", harness.seeded!.rootDepartment.id),
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: "INTERNAL_ERROR" });
    expect(storage.objects.size).toBe(0);
    expect(await harness.db.$count(schema.sysFiles)).toBe(0);
  } finally {
    await harness.dispose();
  }
});

it("retains the original owner and expiry of a legacy report without trusting its name as a module", async () => {
  const storage = createInMemoryObjectStorageClient();
  const harness = await createApiTestHarness({ migrate: false, objectStorage: storage });
  const { db, pool } = harness;
  try {
    await migrateTestDatabaseThrough(db, 22);
    const { superAdminUserId, rootDepartment } = await seedPreSoftDeleteSystem({
      db,
      pool,
      superAdmin: { password: "Admin123!" },
    });
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    const legacy = await pool.query<{ id: string }>(
      `INSERT INTO sys_files(object_key, original_name, mime_type, size_bytes, biz_type, status, dept_id, created_by, expires_at)
       VALUES ('legacy.xlsx', '用户导入错误报告_20261212.xlsx', $1, 123, 'import_error_report', 'ready', $2, $3, $4)
       RETURNING id`,
      [XLSX_MIME_TYPE, rootDepartment.id, superAdminUserId, expiresAt],
    );
    const id = Number(legacy.rows[0]!.id);
    await migrateDatabase(db);
    await migrateDatabase(db);
    const admin = await harness.signIn("admin", "Admin123!");
    await expectDenied(admin, id, 404);
    const [file] = await db.select().from(schema.sysFiles).where(eq(schema.sysFiles.id, id));
    expect(file).toMatchObject({
      createdBy: superAdminUserId,
      expiresAt,
      objectKey: "legacy.xlsx",
      status: "ready",
      importModule: null,
    });
    expect(storage.objects.size).toBe(0);
    expect((await admin.request(`/api/files/${id}/download-url`)).status).toBe(404);
  } finally {
    await harness.dispose();
  }
});

it("authorizes only the current module's importer, including after Impersonation and Permission changes", async () => {
  const storage = createInMemoryObjectStorageClient();
  const harness = await createApiTestHarness({
    seed: true,
    enableDemoModules: true,
    objectStorage: storage,
  });
  try {
    const admin = await harness.signIn("admin", "Admin123!");
    const permission = PERMISSIONS.SYSTEM_USER_IMPORT;
    const role = await admin.json("/api/roles", "POST", {
      code: "report_importer",
      name: "导入人",
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [permission],
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };
    const deptId = harness.seeded!.rootDepartment.id;
    const user = await admin.json("/api/users", "POST", {
      username: "report_importer",
      name: "导入人",
      email: "report@example.test",
      password: "Password123!",
      deptId,
      roleIds: [roleId],
    });
    expect(user.status).toBe(201);
    const { id: userId } = (await user.json()) as { id: string };
    const target = await harness.signIn("report_importer", "Password123!");
    const retention = await admin.json("/api/settings/retention", "PATCH", {
      [exportRetentionDaysSetting.key]: 30,
    });
    expect(retention.status).toBe(200);
    const start = await admin.json(`/api/users/${userId}/impersonate`, "POST");
    expect(start.status).toBe(200);
    admin.applyResponse(start);
    const form = await duplicateUsernameForm("report_importer", deptId);
    form.append("importModule", "other");
    const now = Date.now();
    const rejected = await admin.request("/api/users/import", {
      method: "POST",
      headers: { "Accept-Language": "ja-JP" },
      body: form,
    });
    expect(rejected.status).toBe(422);
    const failure = (await rejected.json()) as ImportValidationFailure;
    expect(failure).toMatchObject({ errorCount: 1, failedRowCount: 1, errorsTruncated: false });
    const id = failure.errorReportFileId!;
    const stopped = await admin.json("/api/sessions/stop-impersonating", "POST");
    expect(stopped.status).toBe(200);
    admin.applyResponse(stopped);
    await expectDenied(admin, id, 403);

    const files = schema.sysFiles;
    const [file] = await harness.db.select().from(files).where(eq(files.id, id));
    expect(file).toMatchObject({
      status: "ready",
      bizType: "import_error_report",
      createdBy: userId,
      importModule: "users",
      originalName: expect.stringMatching(/^ユーザーインポートエラーレポート_\d{8}_\d{6}\.xlsx$/u),
    });
    const lifetime = 24 * 60 * 60 * 1000;
    expect(file!.expiresAt!.getTime()).toBeGreaterThanOrEqual(now + lifetime);
    expect(file!.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + lifetime);
    expect((await target.request(reportPath(id))).status).toBe(200);
    const rolePath = `/api/roles/${roleId}`;
    const filePermissions = [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD];
    const granted = await admin.json(rolePath, "PATCH", {
      permissionCodes: [permission, ...filePermissions, PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE],
    });
    expect(granted.status).toBe(200);
    expect((await target.request(reportPath(id))).status).toBe(200);
    expect((await target.request(`/api/files/${id}/download-url`)).status).toBe(404);
    expect((await target.request(`/api/files/${id}`)).status).toBe(404);
    expect(await (await target.request("/api/files")).json()).toMatchObject({
      items: [],
      total: 0,
    });
    const bind = await target.json("/api/attachment-examples", "POST", {
      recordNo: "IMPORT-REPORT",
      supplements: [id],
    });
    expect(bind.status).toBe(400);
    expect(await bind.json()).toMatchObject({ messageKey: "errors.attachmentUnavailable" });
    expect(await harness.db.$count(schema.sysAttachments)).toBe(0);

    for (const [change, status] of [
      [{ importModule: "other" }, 404],
      [{ importModule: "users", status: "pending" }, 409],
      [{ status: "cleaned" }, 404],
      [{ status: "ready", bizType: "export_artifact" }, 404],
      [{ bizType: "import_error_report", expiresAt: new Date() }, 404],
    ] as const) {
      await harness.db.update(files).set(change).where(eq(files.id, id));
      await expectDenied(target, id, status);
    }
    await harness.db.update(files).set({ expiresAt: file!.expiresAt }).where(eq(files.id, id));
    expect((await target.request(reportPath(id))).status).toBe(200);
    const invalid = await target.json("/api/users/import", "POST", {
      cells: ["Private User", "13812345678", "Hidden123!"],
    });
    expect(invalid.status).toBe(400);
    const revoked = await admin.json(rolePath, "PATCH", { permissionCodes: filePermissions });
    expect(revoked.status).toBe(200);
    await expectDenied(target, id, 403);

    const logs = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.userId, userId));
    expect(logs.find((log) => log.action === permission && log.statusCode === 422)).toMatchObject({
      impersonatedBy: harness.seeded!.superAdminUserId,
      payload: {
        after: {
          module: "users",
          policy: "error",
          status: "validation_failed",
          totalRows: 1,
          importedCount: 0,
          errorCount: 1,
          errorReportFileId: id,
        },
      },
    });
    expect(
      logs.find((log) => log.action === permission + "-error-download" && log.statusCode === 200),
    ).toMatchObject({
      impersonatedBy: null,
      payload: { meta: { module: "users", fileId: id } },
    });
    expect(logs.some((log) => log.action === permission && log.statusCode === 400)).toBe(true);
    expect(JSON.stringify(logs)).not.toMatch(
      /Private User|13812345678|Hidden123!|private\.xlsx|https?:|X-Amz-/,
    );
  } finally {
    await harness.dispose();
  }
});
