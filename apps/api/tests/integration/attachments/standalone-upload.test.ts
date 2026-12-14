import { PERMISSIONS, type PermissionCode } from "@workspace/shared";
import { describe, expect } from "vitest";

import type { AuditLogDetailDto, AuditLogItemDto } from "../../../src/modules/logs/schema";
import type {
  FileDownloadUrlResponseDto,
  PresignUploadResponseDto,
} from "../../../src/modules/storage";
import { attachmentTest as it } from "../../support/attachments";
import { uploadAttachment as upload } from "../../support/file-upload";
import type { TestSession } from "../../support/harness";

describe("Standalone file upload and download", () => {
  it("retains a confirmed standalone original beyond the 24 hour cleanup deadline and serves its bytes", async ({
    admin,
    participant,
    storage,
  }) => {
    const { session, id: userId } = await participant("standalone_owner", [
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ]);
    const original = "private document";
    const name = "standalone-note.txt";
    const id = await upload(session, original, name, { bizType: "standalone", confirm: false });
    const path = `/api/files/${id}`;
    expect((await session.request(path)).status).toBe(404);
    const confirmed = await session.json(`${path}/confirm`, "POST");
    expect(confirmed.status).toBe(200);
    const file = await confirmed.json();
    expect(file).toMatchObject({
      id,
      originalName: name,
      bizType: "standalone",
      status: "ready",
      createdBy: userId,
      expiresAt: null,
    });
    expect(await (await session.json(`${path}/confirm`, "POST")).json()).toEqual(file);

    const pending = await upload(session, "abandoned", name, {
      bizType: "standalone",
      confirm: false,
    });
    await storage.purgeExpiredFiles({
      now: new Date(Date.now() + 25 * 3_600_000),
      exportCutoff: new Date(0),
    });
    expect((await session.json(`/api/files/${pending}/confirm`, "POST")).status).toBe(409);
    expect((await session.request(`/api/files/${pending}/download-url`)).status).toBe(404);
    const metadata = {
      id,
      originalName: name,
      bizType: "standalone",
      expiresAt: null,
      associationStatus: "unlinked",
      canDownload: true,
    };
    expect(await (await session.request(`/api/files?keyword=${name}`)).json()).toMatchObject({
      total: 1,
      items: [{ ...metadata, reference: null }],
    });
    expect(await (await session.request(path)).json()).toMatchObject({
      ...metadata,
      references: [],
      referenceCount: 0,
    });
    const download = await session.request(`${path}/download-url`);
    expect(download.status).toBe(200);
    const { downloadUrl } = (await download.json()) as FileDownloadUrlResponseDto;
    expect(await (await fetch(downloadUrl)).text()).toBe(original);
    const logs = await admin.request(`/api/logs/audit?userId=${userId}`);
    const { items } = (await logs.json()) as { items: AuditLogItemDto[] };
    for (const action of ["system:file:confirm-upload", "system:file:download"]) {
      const entry = items.find((item) => item.action === action && item.hasDiff);
      expect(entry).toMatchObject({ userId, statusCode: 200 });
      const detail = await admin.request(`/api/logs/audit/${entry!.id}`);
      const { payload } = (await detail.json()) as AuditLogDetailDto;
      expect(payload).toMatchObject({ after: { id, bizType: "standalone" } });
      expect(JSON.stringify(payload)).not.toContain(original);
      expect(JSON.stringify(payload)).not.toMatch(/https?:|X-Amz-|objectKey/i);
    }
  });

  it("checks both Permissions on standalone presign and confirmation without restricting business uploads", async ({
    admin,
    participant,
  }) => {
    const uploadOnly = [PERMISSIONS.SYSTEM_FILE_UPLOAD];
    const listOnly = [PERMISSIONS.SYSTEM_FILE_LIST];
    const { session, roleId } = await participant("standalone_grants", uploadOnly);
    const change = async (permissionCodes: PermissionCode[]) => {
      const response = await admin.json(`/api/roles/${roleId}`, "PATCH", { permissionCodes });
      expect(response.status).toBe(200);
    };
    const request = () =>
      session.json("/api/files/presign-upload", "POST", {
        fileName: "owner.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        bizType: "standalone",
      });
    expect((await request()).status).toBe(403);
    await upload(session, "local");
    const both = [...uploadOnly, ...listOnly];
    await change(both);
    const id = await upload(session, "owner", "owner.txt", {
      bizType: "standalone",
      confirm: false,
    });
    const confirm = (user: TestSession) => user.json(`/api/files/${id}/confirm`, "POST");
    const other = await participant("standalone_other", both, "ALL");
    expect((await confirm(other.session)).status).toBe(403);
    for (const grants of [listOnly, uploadOnly]) {
      await change(grants);
      expect((await request()).status).toBe(403);
      expect((await confirm(session)).status).toBe(403);
    }
    await change(both);
    expect((await confirm(session)).status).toBe(200);
    await change(uploadOnly);
    expect((await confirm(session)).status).toBe(403);
    expect((await session.request(`/api/files/${id}`)).status).toBe(403);
  });

  it("accepts UTF-8 text containing a replacement character and a split character at the header boundary", async ({
    admin,
  }) => {
    const text = "�" + "a".repeat(64 * 1024 - 4) + "界";
    const id = await upload(admin, text, "notes.txt", { bizType: "standalone" });
    expect((await admin.request(`/api/files/${id}/download-url`)).status).toBe(200);

    const invalid = await upload(admin, Uint8Array.of(0xe4, 0xb8), "truncated.txt", {
      confirm: false,
    });
    expect((await admin.json(`/api/files/${invalid}/confirm`, "POST")).status).toBe(400);
  });

  it("rejects mismatched contents from both upload sources and schedules removal", async ({
    admin,
    storage,
  }) => {
    for (const bizType of ["standalone", "general_attachment"] as const) {
      for (const [fileName, mimeType, sample] of [
        ["manual.pdf", "application/pdf", "<html>sample</html>"],
        ["picture.png", "image/png", "<svg></svg>"],
        ["picture.jpg", "image/jpeg", "MZ\0\0"],
        ["book.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "plain"],
        ["note.txt", "text/plain", "\0binary"],
        ["note.csv", "text/csv", "<svg></svg>"],
      ] as const) {
        const id = await upload(admin, sample, fileName, { bizType, mimeType, confirm: false });
        const path = `/api/files/${id}`;
        const response = await admin.json(`${path}/confirm`, "POST");
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          messageKey: "errors.uploadedFileTypeMismatch",
        });
        expect((await admin.json(`${path}/confirm`, "POST")).status).toBe(409);
        expect((await admin.request(`${path}/download-url`)).status).toBe(404);
      }
    }
    expect(
      await storage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) }),
    ).toMatchObject({
      updatedFileCount: 12,
      deletedObjectCount: 12,
      failedFileCount: 0,
    });
  });

  it("requires the declared type and byte count before permanently retaining a standalone upload", async ({
    admin,
    rustfs,
  }) => {
    const request = (mimeType: string, sizeBytes: number) =>
      admin.json("/api/files/presign-upload", "POST", {
        fileName: "manual.pdf",
        mimeType,
        sizeBytes,
        bizType: "standalone",
      });
    expect((await request("text/plain", 3)).status).toBe(400);
    expect((await request("application/pdf", 20 * 1024 * 1024 + 1)).status).toBe(400);
    const reserve = async () => {
      const response = await request("application/pdf", 3);
      expect(response.status).toBe(201);
      return (await response.json()) as PresignUploadResponseDto;
    };
    const { fileId } = await reserve();
    const missing = await admin.json(`/api/files/${fileId}/confirm`, "POST");
    expect(await missing.json()).toMatchObject({ messageKey: "errors.uploadedFileMissing" });

    // Write via the storage client to exercise confirmation independently of signed PUT restrictions.
    for (const [contentType, body, messageKey] of [
      ["application/pdf", "", "errors.uploadedFileSizeLimit"],
      ["application/pdf", "too many bytes", "errors.uploadedFileSizeMismatch"],
      ["text/plain", "abc", "errors.uploadedFileTypeMismatch"],
    ] as const) {
      const { fileId: id, uploadUrl } = await reserve();
      const path = `/api/files/${id}`;
      const key = new URL(uploadUrl).pathname.slice(rustfs.config.bucket.length + 2);
      await rustfs.storage.putObject({ key, contentType, body });
      const rejected = await admin.json(`${path}/confirm`, "POST");
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ code: "VALIDATION_ERROR", messageKey });
      expect((await admin.request(path)).status).toBe(404);
      const { items } = (await (await admin.request("/api/logs/audit")).json()) as {
        items: AuditLogItemDto[];
      };
      const entry = items.find((log) => log.path === path + "/confirm");
      expect(entry).toMatchObject({ statusCode: 400, hasDiff: true });
      const detail = await admin.request(`/api/logs/audit/${entry!.id}`);
      expect(await detail.json()).toMatchObject({
        payload: {
          before: { id, status: "pending" },
          after: { id, status: "pending_cleanup" },
        },
      });
    }
  });

  it("applies file Data Scope across Departments and checks download Permission separately for standalone files", async ({
    admin,
    participant,
    harness,
  }) => {
    const department = await admin.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "Materials",
      code: "materials",
      sortOrder: 1,
    });
    expect(department.status).toBe(201);
    const { id: deptId } = (await department.json()) as { id: number };
    const list = PERMISSIONS.SYSTEM_FILE_LIST;
    const download = PERMISSIONS.SYSTEM_FILE_DOWNLOAD;
    const owner = await participant(
      "standalone_author",
      [list, PERMISSIONS.SYSTEM_FILE_UPLOAD],
      "SELF",
      deptId,
    );
    const reader = await participant("standalone_reader", [list, download], "DEPT");
    const name = "originals.txt";
    const id = await upload(owner.session, "first", name, { bizType: "standalone" });
    const second = await upload(owner.session, "second", name, { bizType: "standalone" });
    const path = `/api/files/${id}`;
    const search = `/api/files?keyword=${name}&pageSize=1`;
    expect(await (await owner.session.request(path)).json()).toMatchObject({ canDownload: false });
    expect((await owner.session.request(`${path}/download-url`)).status).toBe(403);
    const { session, roleId } = reader;
    expect(await (await session.request(search)).json()).toMatchObject({ total: 0, items: [] });
    expect((await session.request(path)).status).toBe(404);
    expect((await session.request(`${path}/download-url`)).status).toBe(403);
    const grant = await admin.json(`/api/roles/${roleId}`, "PATCH", {
      dataScope: "CUSTOM",
      customDeptIds: [deptId],
    });
    expect(grant.status).toBe(200);
    expect(await (await session.request(search)).json()).toMatchObject({
      total: 2,
      items: [{ id: second, canDownload: true }],
    });
    expect(await (await session.request(`${search}&page=2`)).json()).toMatchObject({
      total: 2,
      items: [{ id, canDownload: true }],
    });
    expect(await (await session.request(path)).json()).toMatchObject({
      id,
      deptName: "Materials",
      uploaderName: "standalone_author",
      canDownload: true,
    });
    const signed = await session.request(`${path}/download-url`);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as FileDownloadUrlResponseDto;
    expect(await (await fetch(downloadUrl)).text()).toBe("first");
  });
});
