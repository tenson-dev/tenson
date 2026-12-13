import { schema } from "@workspace/db";
import { FILE_BIZ_TYPES, FILE_STATUSES, PERMISSIONS, type PermissionCode } from "@workspace/shared";
import { eq, sql } from "drizzle-orm";
import { describe, expect } from "vitest";

import { filePreviewUrlResponseSchema } from "../../../src/modules/storage/schema";
import { attachmentTest as it, records } from "../../support/attachments";
import { uploadAttachment as upload } from "../../support/file-upload";
import type { TestSession } from "../../support/harness";

describe("File management queries and references", () => {
  it("finds an uploaded file by its entire 255-character name", async ({ admin }) => {
    const originalName = "a".repeat(251) + ".txt";
    const id = await upload(admin, "x", originalName, { bizType: "standalone" });
    const result = await admin.request("/api/files?keyword=" + originalName);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ total: 1, items: [{ id, originalName }] });
  });

  it("previews only available files in scope with download Permission", async ({
    admin,
    participant,
  }) => {
    const id = await upload(admin, "001,hello", "report.csv", {
      mimeType: "text/csv",
      bizType: "standalone",
    });
    const path = `/api/files/${id}/preview-url`;
    const { session: reader } = await participant(
      "preview_reader",
      [PERMISSIONS.SYSTEM_FILE_LIST],
      "ALL",
    );
    expect((await reader.request(path)).status).toBe(403);
    const { session: other } = await participant("preview_other", [
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ]);
    expect((await other.request(path)).status).toBe(403);
    const response = await admin.request(path);
    expect(response.status).toBe(200);
    const { previewUrl } = filePreviewUrlResponseSchema.parse(await response.json());
    expect(await (await fetch(previewUrl)).text()).toBe("001,hello");
    expect((await admin.json(`/api/files/${id}`, "DELETE")).status).toBe(202);
    expect((await admin.request(path)).status).toBe(404);
    const zip = await upload(admin, "zip", "archive.zip", {
      mimeType: "application/zip",
      bizType: "standalone",
    });
    expect((await admin.request(`/api/files/${zip}/preview-url`)).status).toBe(404);
    const temp = await upload(admin, "temporary");
    expect((await admin.request(`/api/files/${temp}/preview-url`)).status).toBe(404);
  });

  it("keeps the file Department after a transfer and returns the localized field with the original record number", async ({
    admin,
    participant,
    harness,
  }) => {
    const { session, id } = await participant("detail_reader", [
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    ]);
    const fileId = await upload(session, "report", "report.txt");
    const saved = await session.json(records, "POST", {
      recordNo: "1e3",
      body: [fileId],
      supplements: [],
    });
    expect(saved.status).toBe(201);
    // The file retains its Department when the uploader moves.
    const department = await admin.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "New department",
      code: "new_department",
      sortOrder: 8,
    });
    expect(department.status).toBe(201);
    const { id: deptId } = (await department.json()) as { id: number };
    expect((await admin.json(`/api/users/${id}`, "PATCH", { deptId })).status).toBe(200);
    const response = await session.request(`/api/files/${fileId}`, {
      headers: { "Accept-Language": "ja-JP" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: fileId,
      deptName: harness.seeded!.rootDepartment.name,
      canDownload: true,
      referenceCount: 1,
      references: [
        {
          entityName: "添付ファイルのサンプル",
          recordNo: "1e3",
          fieldName: "本文",
          detailPath: "/examples/attachments",
        },
      ],
    });
  });

  it("requires a separate file list Permission and shows the uploader their own confirmed temporary file", async ({
    admin,
    participant,
  }) => {
    const { session, roleId } = await participant("list_uploader", [
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    ]);
    const fileId = await upload(session, "saved locally", "临时.txt");
    expect((await session.request("/api/files")).status).toBe(403);
    const grant = await admin.json(`/api/roles/${roleId}`, "PATCH", {
      permissionCodes: [PERMISSIONS.SYSTEM_FILE_LIST],
    });
    expect(grant.status).toBe(200);
    const response = await session.request("/api/files");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      page: 1,
      pageSize: 10,
      total: 1,
      items: [
        {
          id: fileId,
          originalName: "临时.txt",
          mimeType: "text/plain",
          bizType: "general_attachment",
          expiresAt: expect.any(String),
          sizeBytes: 13,
          uploaderName: "list_uploader",
          uploaderArchived: false,
          createdAt: expect.any(String),
          associationStatus: "unlinked",
          reference: null,
          canDownload: false,
          canDelete: false,
        },
      ],
    });
    expect((await session.request(`/api/files/${fileId}/download-url`)).status).toBe(403);
  });

  it("counts a shared file once and only shows references readable in the current Department in search and detail", async ({
    admin,
    participant,
    harness,
  }) => {
    const root = harness.seeded!.rootDepartment.id;
    const dept = await admin.json("/api/departments", "POST", {
      parentId: root,
      name: "File list",
      code: "file_list",
      sortOrder: 7,
    });
    expect(dept.status).toBe(201);
    const { id: deptId } = (await dept.json()) as { id: number };
    const reader = await participant(
      "list_reader",
      [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ],
      "DEPT",
    );
    const writer = await participant(
      "list_writer",
      [
        PERMISSIONS.SYSTEM_FILE_LIST,
        PERMISSIONS.SYSTEM_FILE_UPLOAD,
        PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
        PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
        PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      ],
      "DEPT",
      deptId,
    );
    const shared = await upload(writer.session, "shared bytes", "shared-note.txt");
    const other = await upload(writer.session, "private bytes", "private-note.txt");
    const hidden = await writer.session.json(records, "POST", {
      recordNo: "LIST-PRIVATE",
      supplements: [shared, other],
    });
    expect(hidden.status).toBe(201);
    const own = await upload(admin, "local bytes", "local-note.txt");
    const visible = await admin.json(records, "POST", {
      recordNo: "LIST-PUBLIC",
      supplements: [own],
    });
    expect(visible.status).toBe(201);
    const { id } = (await visible.json()) as { id: number };
    // The form cannot attach a different User's file by ID. Model an existing shared reference.
    await harness.db.insert(schema.sysAttachments).values({
      fileId: shared,
      entityType: "attachment_example",
      entityId: String(id),
      field: "supplements",
      sortOrder: 1,
      linkedBy: harness.seeded!.superAdminUserId,
    });

    const list = async (session: TestSession, params: string) => {
      const res = await session.request(`/api/files?${params}`, {
        headers: { "Accept-Language": "en-US" },
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    const page = await list(reader.session, "keyword=list-&pageSize=1&page=2");
    expect(page).toMatchObject({
      total: 2,
      page: 2,
      pageSize: 1,
      items: [
        {
          id: shared,
          uploaderName: "list_writer",
          associationStatus: "linked",
          reference: { entityName: "Attachment example", recordNo: "LIST-PUBLIC" },
          canDownload: false,
        },
      ],
    });
    expect(JSON.stringify(page)).not.toMatch(/PRIVATE|objectKey|downloadUrl|linkedBy/i);
    expect(await list(reader.session, "keyword=LIST-PRIVATE")).toMatchObject({
      total: 0,
      items: [],
    });
    expect(await list(reader.session, "keyword=private-note")).toMatchObject({
      total: 0,
      items: [],
    });
    expect(await list(admin, "keyword=LIST-")).toMatchObject({ total: 3 });
    expect(await list(admin, "keyword=LIST-PUBLIC")).toMatchObject({
      total: 2,
      items: [{ id: own }, { id: shared, reference: { recordNo: "LIST-PUBLIC" } }],
    });
    expect(await list(writer.session, "keyword=shared-note")).toMatchObject({
      total: 1,
      items: [{ id: shared, canDownload: true, reference: { recordNo: "LIST-PRIVATE" } }],
    });
    const detail = `/api/files/${shared}`;
    const response = await reader.session.request(detail, {
      headers: { "Accept-Language": "en-US" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: shared,
      originalName: "shared-note.txt",
      bizType: "general_attachment",
      expiresAt: null,
      sizeBytes: 12,
      mimeType: "text/plain",
      uploaderName: "list_writer",
      uploaderArchived: false,
      deptName: "File list",
      createdAt: expect.any(String),
      associationStatus: "linked",
      canDownload: false,
      canDelete: false,
      referenceCount: 1,
      references: [
        {
          entityName: "Attachment example",
          recordNo: "LIST-PUBLIC",
          fieldName: "Supporting materials",
          detailPath: "/examples/attachments",
        },
      ],
    });
    expect((await reader.session.request(`/api/files/${other}`)).status).toBe(404);
    const all = await admin.request(detail, { headers: { "Accept-Language": "zh-CN" } });
    const summary = {
      entityName: "附件示例",
      fieldName: "补充材料",
      detailPath: "/examples/attachments",
    };
    expect(await all.json()).toMatchObject({
      referenceCount: 2,
      references: expect.arrayContaining([
        { ...summary, recordNo: "LIST-PRIVATE" },
        { ...summary, recordNo: "LIST-PUBLIC" },
      ]),
    });
    const original = `${records}/LIST-PRIVATE`;
    expect((await writer.session.request(original)).status).toBe(200);
    expect((await writer.session.request(detail)).status).toBe(200);
    const download = `/api/files/${shared}/download-url`;
    expect((await reader.session.request(download)).status).toBe(403);
    const signed = await writer.session.request(download);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as { downloadUrl: string };
    expect(await (await fetch(downloadUrl)).text()).toBe("shared bytes");

    const revoke = (permissionCodes: PermissionCode[]) =>
      admin.json(`/api/roles/${writer.roleId}`, "PATCH", { permissionCodes });
    expect(
      (await revoke([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD])).status,
    ).toBe(200);
    expect(await list(writer.session, "")).toMatchObject({ total: 0, items: [] });
    expect((await writer.session.request(detail)).status).toBe(404);
    expect((await writer.session.request(original)).status).toBe(403);
    expect((await writer.session.request(download)).status).toBe(403);
    expect((await revoke([PERMISSIONS.EXAMPLE_ATTACHMENT_READ])).status).toBe(200);
    expect((await writer.session.request("/api/files")).status).toBe(403);
    expect((await writer.session.request(detail)).status).toBe(403);
    expect((await writer.session.request(original)).status).toBe(200);
  });

  it("keeps historical and special-purpose files out of management and standalone candidates", async ({
    admin,
    participant,
    harness,
  }) => {
    const owner = await participant("list_owner", [
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ]);
    const coworker = await participant("list_coworker", [PERMISSIONS.SYSTEM_FILE_LIST], "ALL");
    const fresh = await upload(owner.session, "new", "lifecycle-active.txt");
    const expired = await upload(owner.session, "old", "lifecycle-expired.txt");
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: new Date() })
      .where(eq(schema.sysFiles.id, expired));
    const file = {
      originalName: "lifecycle-excluded.txt",
      sizeBytes: 3,
      mimeType: "text/plain",
      createdBy: owner.id,
      deptId: harness.seeded!.rootDepartment.id,
      status: FILE_STATUSES.READY,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const excluded = await harness.db
      .insert(schema.sysFiles)
      .values([
        { ...file, objectKey: "unreadable-business" },
        { ...file, objectKey: "permanent", expiresAt: null },
        { ...file, objectKey: "pending", status: FILE_STATUSES.PENDING },
        { ...file, objectKey: "cleaned", status: FILE_STATUSES.CLEANED },
        { ...file, objectKey: "avatar", expiresAt: null, bizType: FILE_BIZ_TYPES.USER_AVATAR },
        { ...file, objectKey: "export", expiresAt: null, bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT },
        {
          ...file,
          objectKey: "report",
          expiresAt: null,
          bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
        },
      ])
      .returning({ id: schema.sysFiles.id });
    await harness.db.insert(schema.sysAttachments).values({
      entityType: "unknown",
      entityId: "42",
      field: "extra",
      fileId: excluded[0]!.id,
      linkedBy: owner.id,
      sortOrder: 0,
    });
    const list = async (session: TestSession, associationStatus?: string) => {
      const params = new URLSearchParams({ keyword: "lifecycle-" });
      if (associationStatus) params.set("associationStatus", associationStatus);
      const res = await session.request(`/api/files?${params.toString()}`);
      expect(res.status).toBe(200);
      return res.json();
    };
    const active = {
      id: fresh,
      associationStatus: "unlinked",
      reference: null,
      canDownload: false,
    };
    for (const user of [owner.session, admin]) {
      expect(await list(user)).toMatchObject({ total: 1, items: [active] });
      expect(await list(user, "unlinked")).toMatchObject({ total: 1, items: [active] });
      const detail = await user.request(`/api/files/${fresh}`);
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({
        id: fresh,
        associationStatus: "unlinked",
        canDownload: false,
        references: [],
        referenceCount: 0,
      });
      expect((await user.request(`/api/files/${expired}`)).status).toBe(404);
    }
    expect(await list(coworker.session)).toMatchObject({ total: 0, items: [] });
    expect((await coworker.session.request(`/api/files/${fresh}`)).status).toBe(404);
    expect((await admin.request("/api/files?associationStatus=pending_cleanup")).status).toBe(400);
    for (const { id } of excluded) {
      expect((await owner.session.request(`/api/files/${id}`)).status).toBe(404);
    }
    const original = await upload(owner.session, "new", file.originalName, {
      bizType: "standalone",
    });
    const candidates = await admin.request(`${records}/body/candidates?keyword=lifecycle-`);
    expect(candidates.status).toBe(200);
    expect(await candidates.json()).toMatchObject({ total: 1, items: [{ id: original }] });
  });

  it("keeps standalone files linked when their references are hidden and counts only readable references", async ({
    admin,
    participant,
    harness,
  }) => {
    const owner = await participant("reference_owner", [
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
    ]);
    const fileId = await upload(owner.session, "shared", "owner-guide.txt", {
      bizType: "standalone",
    });
    // 预置跨 User 引用。文件的 Data Scope 和记录的 Data Scope 由各自的创建者决定。
    async function link(session: TestSession, linkedBy: string, recordNo: string) {
      const saved = await session.json(records, "POST", { recordNo, supplements: [] });
      expect(saved.status).toBe(201);
      const { id } = (await saved.json()) as { id: number };
      await harness.db.insert(schema.sysAttachments).values({
        fileId,
        entityType: "attachment_example",
        entityId: String(id),
        field: "supplements",
        sortOrder: 0,
        linkedBy,
      });
    }
    const detail = `/api/files/${fileId}`;
    const search = async (session: TestSession, keyword: string, status = "linked") => {
      const result = await session.request(
        `/api/files?bizType=standalone&associationStatus=${status}&keyword=${keyword}&pageSize=1`,
      );
      expect(result.status).toBe(200);
      return result.json();
    };
    await link(admin, harness.seeded!.superAdminUserId, "REF-HIDDEN");
    const original = { id: fileId, associationStatus: "linked", canDownload: true };
    expect(await search(owner.session, "owner-guide")).toMatchObject({
      total: 1,
      items: [{ ...original, reference: null }],
    });
    expect(await search(owner.session, "owner-guide", "unlinked")).toMatchObject({
      total: 0,
      items: [],
    });
    expect(await (await owner.session.request(detail)).json()).toMatchObject({
      ...original,
      references: [],
      referenceCount: 0,
    });
    await link(owner.session, owner.id, "REF-READABLE");
    expect(await search(owner.session, "REF-HIDDEN")).toMatchObject({ total: 0, items: [] });
    expect(await search(owner.session, "REF-")).toMatchObject({
      total: 1,
      items: [{ ...original, reference: { recordNo: "REF-READABLE" } }],
    });
    expect(await (await owner.session.request(detail)).json()).toMatchObject({
      referenceCount: 1,
      references: [{ recordNo: "REF-READABLE" }],
    });
    expect(await search(admin, "REF-")).toMatchObject({ total: 1, items: [{ id: fileId }] });
    expect(await (await admin.request(detail)).json()).toMatchObject({ referenceCount: 2 });
  });

  it("filters by file source before counting and paging matching files with the same name", async ({
    admin,
  }) => {
    const name = "source-match.txt";
    const first = await upload(admin, "first", name, { bizType: "standalone" });
    const temporary = await upload(admin, "draft", name);
    const second = await upload(admin, "second", name, { bizType: "standalone" });
    const search = async (bizType: string, page = 1) => {
      const params = new URLSearchParams({
        bizType,
        keyword: "source-match",
        fileType: ".txt",
        associationStatus: "unlinked",
        page: String(page),
        pageSize: "1",
        sortOrder: "asc",
      });
      const result = await admin.request(`/api/files?${params.toString()}`);
      expect(result.status).toBe(200);
      return result.json();
    };
    expect(await search("standalone")).toMatchObject({
      total: 2,
      items: [{ id: first, bizType: "standalone" }],
    });
    expect(await search("standalone", 2)).toMatchObject({
      total: 2,
      items: [{ id: second, bizType: "standalone" }],
    });
    expect(await search("general_attachment")).toMatchObject({
      total: 1,
      items: [{ id: temporary, bizType: "general_attachment" }],
    });
    expect((await admin.request("/api/files?bizType=user_avatar")).status).toBe(400);
  });

  it("filters and sorts the file list across local midnights using an exclusive end, a literal keyword, format and status", async ({
    admin,
    harness,
  }) => {
    const before = await upload(admin, "previous", "previous.txt");
    const first = await upload(admin, "first", "first.v2.TXT");
    const last = await upload(admin, "last", "last.txt");
    const next = await upload(admin, "next", "next.txt");
    const pdf = await upload(admin, "pdf", "other.pdf", { mimeType: "application/pdf" });
    const temporary = await upload(admin, "draft", "RANGE_08.txt");
    const saved = await admin.json(records, "POST", {
      recordNo: "RANGE_08",
      supplements: [before, first, last, next, pdf],
    });
    expect(saved.status).toBe(201);
    // Keep the final PostgreSQL microsecond of the day, beyond JS Date precision.
    for (const [fileId, time] of [
      [before, "2026-12-11T15:59:59.999999Z"],
      [first, "2026-12-11T16:00:00Z"],
      [last, "2026-12-12T15:59:59.999999Z"],
      [next, "2026-12-12T16:00:00Z"],
      [pdf, "2026-12-12T09:15:00Z"],
      [temporary, "2026-12-12T09:16:00Z"],
    ] as const) {
      await harness.db
        .update(schema.sysFiles)
        .set({ createdAt: sql`${time}::timestamptz` })
        .where(eq(schema.sysFiles.id, fileId));
    }
    const search = async (timezone: string, startAt: string, endBefore: string) => {
      const params = new URLSearchParams({
        bizType: "general_attachment",
        fileType: ".txt",
        keyword: "range_08",
        associationStatus: "linked",
        sortBy: "createdAt",
        sortOrder: "asc",
        startAt,
        endBefore,
      });
      const res = await admin.request(`/api/files?${params.toString()}`, {
        headers: { "Accept-Language": "ja-JP", "X-Timezone": timezone },
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(
      await search("Asia/Shanghai", "2026-12-11T16:00:00Z", "2026-12-12T16:00:00Z"),
    ).toMatchObject({
      total: 2,
      items: [{ id: first, reference: { entityName: "添付ファイルのサンプル" } }, { id: last }],
    });
    expect(
      await search("America/Los_Angeles", "2026-12-12T08:00:00Z", "2026-12-13T08:00:00Z"),
    ).toMatchObject({
      total: 2,
      items: [{ id: last }, { id: next }],
    });
    const notWildcard = await admin.request("/api/files?keyword=RANGE%25");
    expect(await notWildcard.json()).toMatchObject({ total: 0, items: [] });
    expect((await admin.request("/api/files?fileType=.exe")).status).toBe(400);
  });
});
