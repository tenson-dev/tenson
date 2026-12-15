import { schema } from "@workspace/db";
import {
  DATA_SCOPES,
  EXPORT_BIZ_TYPES,
  EXPORT_JOB_STATUSES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  PERMISSIONS,
} from "@workspace/shared";
import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { XLSX_MIME_TYPE } from "../../../src/modules/excel";
import type {
  ExportDownloadUrlResponseDto,
  ExportJobListResponseDto,
} from "../../../src/modules/exports";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";
import { exportFilteredUsers } from "../../support/user-export";

async function expectDenied(session: TestSession, jobId: number, status: number) {
  for (const endpoint of ["download-url", "download"]) {
    const response = await session.request(`/api/exports/${jobId}/${endpoint}`);
    expect(response.status).toBe(status);
    expect(response.headers.has("location")).toBe(false);
    expect(await response.json()).not.toHaveProperty("downloadUrl");
  }
}

describe("Export Center and completion notification downloads", () => {
  let rustfs: RustFsTestContainer;
  let harness: ApiTestHarness;
  let admin: TestSession;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
    harness = await createApiTestHarness({
      seed: true,
      enableDemoModules: true,
      objectStorage: rustfs.storage,
      syncExportMaxRows: 1,
    });
    admin = await harness.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await harness?.dispose();
    await rustfs?.stop();
  });

  async function createExporter(username: string) {
    const role = await admin.json("/api/roles", "POST", {
      code: username,
      name: username,
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_EXPORT],
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };
    const password = "Password123!";
    const created = await admin.json("/api/users", "POST", {
      username,
      name: username,
      email: `${username}@example.com`,
      password,
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [roleId],
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    return { id, roleId, session: await harness.signIn(username, password) };
  }

  async function historicalExport(createdBy: string) {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("用户列表").addRows([["用户名"], ["admin"]]);
    const contents = Buffer.from(await workbook.xlsx.writeBuffer());
    const fileName = "historical.xlsx";
    const objectKey = `export_artifact/${createdBy}/${fileName}`;
    const expiresAt = new Date(Date.now() + 3600_000);
    await rustfs.storage.putObject({ key: objectKey, body: contents, contentType: XLSX_MIME_TYPE });
    const [file] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey,
        originalName: fileName,
        mimeType: XLSX_MIME_TYPE,
        sizeBytes: contents.length,
        bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
        status: FILE_STATUSES.READY,
        deptId: harness.seeded!.rootDepartment.id,
        createdBy,
        expiresAt,
      })
      .returning();
    const [job] = await harness.db
      .insert(schema.sysExportJobs)
      .values({
        bizType: EXPORT_BIZ_TYPES.USERS,
        fileName,
        // Completed jobs predate both row and column selection.
        queryParams: { keyword: "admin", sortBy: "username", sortOrder: "asc" },
        status: EXPORT_JOB_STATUSES.COMPLETED,
        totalRows: 1,
        fileId: file!.id,
        createdBy,
        expiresAt,
        finishedAt: new Date(),
      })
      .returning();
    return { id: job!.id, fileId: file!.id, objectKey, contents, fileName, expiresAt };
  }

  it("preserves the historical workbook after Data Scope narrows, but stops both links after Permission revocation", async () => {
    const owner = await createExporter("historical_exporter");
    const { session, roleId } = owner;
    const { id, fileId, contents, fileName, expiresAt } = await historicalExport(owner.id);
    const list = await session.request("/api/exports");
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      total: 1,
      items: [
        {
          id,
          bizType: "users",
          status: "completed",
          fileId,
          fileName,
          totalRows: 1,
          expiresAt: expiresAt.toISOString(),
        },
      ],
    });
    await expectDenied(admin, id, 403);

    async function downloadOriginal() {
      const link = await session.request(`/api/exports/${id}/download-url`);
      expect(link.status).toBe(200);
      const result = (await link.json()) as ExportDownloadUrlResponseDto;
      expect(result).toMatchObject({ jobId: id, fileId, fileName });
      const redirect = await session.request(`/api/exports/${id}/download`);
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("cache-control")).toBe("no-store");
      for (const url of [result.downloadUrl, redirect.headers.get("location")!]) {
        const response = await fetch(url);
        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(contents);
      }
      return result.downloadUrl;
    }

    const generic = `/api/files/${fileId}/download-url`;
    expect((await session.request(generic)).status).toBe(403);
    await downloadOriginal();

    const rolePath = `/api/roles/${roleId}`;
    const narrowed = await admin.json(rolePath, "PATCH", { dataScope: DATA_SCOPES.SELF });
    expect(narrowed.status).toBe(200);
    await downloadOriginal();

    const files = [PERMISSIONS.SYSTEM_FILE_DOWNLOAD, PERMISSIONS.SYSTEM_FILE_LIST];
    const grant = await admin.json(rolePath, "PATCH", {
      permissionCodes: [
        ...files,
        PERMISSIONS.SYSTEM_USER_EXPORT,
        PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      ],
    });
    expect(grant.status).toBe(200);
    const issued = await downloadOriginal();
    expect((await session.request(generic)).status).toBe(404);
    expect((await session.request(`/api/files/${fileId}`)).status).toBe(404);
    expect(await (await session.request("/api/files")).json()).toMatchObject({
      total: 0,
      items: [],
    });
    const bind = await session.json("/api/attachment-examples", "POST", {
      recordNo: "EXCEL-ARTIFACT",
      supplements: [fileId],
    });
    expect(bind.status).toBe(400);
    expect(await bind.json()).toMatchObject({ messageKey: "errors.attachmentUnavailable" });
    expect(
      await harness.db.$count(schema.sysAttachments, eq(schema.sysAttachments.fileId, fileId)),
    ).toBe(0);

    expect((await admin.json(rolePath, "PATCH", { permissionCodes: files })).status).toBe(200);
    await expectDenied(session, id, 403);
    expect((await session.request(generic)).status).toBe(404);
    expect(Buffer.from(await (await fetch(issued)).arrayBuffer())).toEqual(contents);
  });

  it("requires a completed Export Job and its own ready export artifact before either expires", async () => {
    const { id, fileId, objectKey, expiresAt } = await historicalExport(
      harness.seeded!.superAdminUserId,
    );
    const jobs = schema.sysExportJobs;
    const files = schema.sysFiles;
    for (const [status, expected] of [
      ["pending", 409],
      ["processing", 409],
      ["failed", 400],
      ["expired", 404],
    ] as const) {
      await harness.db.update(jobs).set({ status }).where(eq(jobs.id, id));
      expect(await (await admin.request("/api/exports")).json()).toMatchObject({
        total: 1,
        items: [{ id, status }],
      });
      await expectDenied(admin, id, expected);
    }

    await harness.db
      .update(jobs)
      .set({ status: "completed", expiresAt: new Date() })
      .where(eq(jobs.id, id));
    await expectDenied(admin, id, 404);
    await harness.db.update(jobs).set({ expiresAt }).where(eq(jobs.id, id));
    const other = await createExporter("other_exporter");
    for (const [change, expected] of [
      [{ status: "pending" }, 409],
      [{ status: "cleaned" }, 404],
      [{ status: "ready", expiresAt: new Date() }, 404],
      [{ expiresAt, createdBy: other.id }, 403],
      [
        {
          createdBy: harness.seeded!.superAdminUserId,
          bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
        },
        404,
      ],
    ] as const) {
      await harness.db.update(files).set(change).where(eq(files.id, fileId));
      await expectDenied(admin, id, expected);
    }
    expect((await rustfs.storage.headObject(objectKey)).exists).toBe(true);
  });

  it("assigns the Export Job and file to the target User while preserving the Impersonation operator's Locale and Time Zone", async () => {
    const target = await createExporter("impersonated_exporter");
    const operator = await harness.signIn("admin", "Admin123!");
    const operatorId = harness.seeded!.superAdminUserId;
    await harness.db
      .update(schema.sysUsers)
      .set({ createdAt: new Date("2030-01-01T02:03:04Z") })
      .where(eq(schema.sysUsers.id, operatorId));
    expect(
      (
        await target.session.json("/api/me/preferences", "PATCH", {
          locale: "en-US",
          timezone: "UTC",
        })
      ).status,
    ).toBe(200);
    const started = await operator.json(`/api/users/${target.id}/impersonate`, "POST");
    expect(started.status).toBe(200);
    operator.applyResponse(started);
    const accepted = await exportFilteredUsers(
      operator,
      { sortBy: "createdAt", sortOrder: "desc" },
      { "Accept-Language": "ja-JP", "X-Timezone": "America/New_York" },
    );
    expect(accepted.status).toBe(202);
    const {
      job: { id },
    } = (await accepted.json()) as { job: { id: number } };
    const stopped = await operator.json("/api/sessions/stop-impersonating", "POST");
    expect(stopped.status).toBe(200);
    operator.applyResponse(stopped);

    const worker = harness.exportsModule.startWorker();
    try {
      await worker.waitUntilReady();
      await waitForCondition(async () => {
        const list = await target.session.request("/api/exports");
        const { items } = (await list.json()) as ExportJobListResponseDto;
        return items.some((job) => job.id === id && job.status === "completed");
      }, 15_000);
    } finally {
      await worker.close();
    }
    await expectDenied(operator, id, 403);
    const signed = await target.session.request(`/api/exports/${id}/download-url`);
    expect(signed.status).toBe(200);
    const { downloadUrl, fileId } = (await signed.json()) as ExportDownloadUrlResponseDto;
    const [file] = await harness.db
      .select()
      .from(schema.sysFiles)
      .where(eq(schema.sysFiles.id, fileId));
    expect(file).toMatchObject({
      createdBy: target.id,
      bizType: "export_artifact",
      status: "ready",
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await (await fetch(downloadUrl)).arrayBuffer());
    const sheet = workbook.worksheets[0]!;
    expect(sheet.name).toBe("ユーザー一覧");
    expect(sheet.getCell("A2").text).toBe("admin");
    expect(sheet.getCell("H2").text).toBe("2029/12/31 21:03:04");

    const logs = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.userId, target.id));
    expect(logs).toContainEqual(
      expect.objectContaining({
        action: "system:user:export",
        statusCode: 202,
        impersonatedBy: operatorId,
      }),
    );
    expect(logs).toContainEqual(
      expect.objectContaining({
        action: "system:export:download",
        statusCode: 200,
        impersonatedBy: null,
      }),
    );
    expect(JSON.stringify(logs)).not.toMatch(/https?:|X-Amz-|objectKey/i);
  });
});
