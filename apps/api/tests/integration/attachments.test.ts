import { schema, seedRbacCore } from "@workspace/db";
import {
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  PERMISSIONS,
  type DataScope,
  type PermissionCode,
} from "@workspace/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withTimeout } from "../../src/lib/async-utils";
import { attachmentExample } from "../../src/modules/attachment-examples/definition";
import { listFileCandidates } from "../../src/modules/attachments/candidates";
import { syncAttachments } from "../../src/modules/attachments/service";
import type { AuditLogDetailDto, AuditLogItemDto } from "../../src/modules/logs/schema";
import {
  createFileStorageService,
  type FileDownloadUrlResponseDto,
  type PresignUploadResponseDto,
} from "../../src/modules/storage";
import { uploadAttachment as upload } from "../support/file-upload";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../support/rustfs";

const records = "/api/attachment-examples";

describe("Attachment example with private files", () => {
  let rustfs: RustFsTestContainer;
  let harness: ApiTestHarness;
  let admin: TestSession;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
      rateLimit: { mutation: { windowMs: 60_000, max: 240 } },
    });
    admin = await harness.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await harness?.dispose();
    await rustfs?.stop();
  });

  async function participant(
    username: string,
    permissionCodes: PermissionCode[],
    dataScope: DataScope = "SELF",
    deptId = harness.seeded!.rootDepartment.id,
    customDeptIds: number[] = [],
  ) {
    const role = await admin.json("/api/roles", "POST", {
      code: username,
      name: username,
      permissionCodes,
      dataScope,
      customDeptIds,
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };
    const password = "Password123!";
    const user = await admin.json("/api/users", "POST", {
      username,
      name: username,
      email: `${username}@example.com`,
      password,
      deptId,
      roleIds: [roleId],
    });
    expect(user.status).toBe(201);
    const { id } = (await user.json()) as { id: string };
    return { id, roleId, session: await harness.signIn(username, password) };
  }

  it("immediately retires a standalone file, preserving only existing download URLs until cleanup", async () => {
    const name = "retire-me.txt";
    const id = await upload(admin, "original bytes", name, { bizType: "standalone" });
    const path = `/api/files/${id}`;
    const signed = await admin.request(`${path}/download-url`);
    const { downloadUrl } = (await signed.json()) as FileDownloadUrlResponseDto;
    const accepted = await admin.json(path, "DELETE");
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ id, associationStatus: "pending_cleanup" });
    const pending = {
      id,
      associationStatus: "pending_cleanup",
      canDownload: false,
      canDelete: false,
      expiresAt: expect.any(String),
    };
    expect(await (await admin.request(path)).json()).toMatchObject(pending);
    const list = await admin.request(
      `/api/files?keyword=${name}&associationStatus=pending_cleanup`,
    );
    expect(await list.json()).toMatchObject({ total: 1, items: [pending] });
    expect((await admin.request(`${path}/download-url`)).status).toBe(404);
    expect((await admin.json(`${path}/confirm`, "POST")).status).toBe(404);
    expect((await admin.json(path, "DELETE")).status).toBe(409);
    expect(await (await fetch(downloadUrl)).text()).toBe("original bytes");
  });

  it("keeps a retired standalone file unavailable even on a server behind the deletion clock", async () => {
    const id = await upload(admin, "do not restore", "retired.txt", { bizType: "standalone" });
    const path = `/api/files/${id}`;
    expect((await admin.json(path, "DELETE")).status).toBe(202);
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: new Date(Date.now() + 60_000) })
      .where(eq(schema.sysFiles.id, id));
    expect(await (await admin.request(path)).json()).toMatchObject({
      associationStatus: "pending_cleanup",
      canDownload: false,
      canDelete: false,
    });
    expect((await admin.request(`${path}/download-url`)).status).toBe(404);
    expect((await admin.json(`${path}/confirm`, "POST")).status).toBe(404);
  });

  it("requires both current Permissions and the file Data Scope without granting deletion on reseed", async () => {
    const list = PERMISSIONS.SYSTEM_FILE_LIST;
    const remove = PERMISSIONS.SYSTEM_FILE_DELETE;
    const { session, roleId } = await participant("standalone_deleter", [list], "ALL");
    const fileId = await upload(admin, "original", "retire-other.txt", {
      bizType: "standalone",
    });
    const path = `/api/files/${fileId}`;
    const role = `/api/roles/${roleId}`;
    await seedRbacCore(harness.db);
    expect(await (await admin.request(role)).json()).toMatchObject({ permissionCodes: [list] });
    const catalog = await admin.request("/api/permissions");
    const { items } = (await catalog.json()) as { items: { code: string }[] };
    expect(items.filter((item) => item.code === "system:file:delete")).toHaveLength(1);
    const change = async (permissionCodes: PermissionCode[], dataScope: DataScope = "ALL") => {
      const res = await admin.json(role, "PATCH", { permissionCodes, dataScope });
      expect(res.status).toBe(200);
    };
    expect(await (await session.request(path)).json()).toMatchObject({ canDelete: false });
    expect((await session.json(path, "DELETE")).status).toBe(403);
    await change([remove]);
    expect((await session.json(path, "DELETE")).status).toBe(403);
    await change([list, remove], "SELF");
    expect((await session.json(path, "DELETE")).status).toBe(404);
    await change([list, remove]);
    expect(
      await (await session.request("/api/files?keyword=retire-other.txt")).json(),
    ).toMatchObject({
      items: [{ id: fileId, canDelete: true, canDownload: false }],
    });
    await change([list]);
    expect((await session.json(path, "DELETE")).status).toBe(403);
  });

  it("audits a retried cross-User deletion once and preserves the uploader during Impersonation", async () => {
    const { id: userId } = await participant(
      "impersonated_deleter",
      [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DELETE],
      "ALL",
    );
    const fileId = await upload(admin, "private original contents", "audited.txt", {
      bizType: "standalone",
    });
    const path = `/api/files/${fileId}`;
    const operator = await harness.signIn("admin", "Admin123!");
    const start = await operator.json(`/api/users/${userId}/impersonate`, "POST");
    expect(start.status).toBe(200);
    operator.applyResponse(start);
    const headers = { "Idempotency-Key": "delete-original" };
    expect((await operator.json(path, "DELETE", undefined, headers)).status).toBe(202);
    expect((await operator.json(path, "DELETE", undefined, headers)).status).toBe(202);
    const logs = await admin.request(
      `/api/logs/audit?userId=${userId}&action=system:file:delete&statusCode=202`,
    );
    const entries = (await logs.json()) as { items: AuditLogItemDto[] };
    expect(entries.items).toHaveLength(1);
    expect(entries.items[0]).toMatchObject({
      userId,
      impersonatedBy: harness.seeded!.superAdminUserId,
      path,
      hasDiff: true,
    });
    const detail = await admin.request(`/api/logs/audit/${entries.items[0]!.id}`);
    const { payload } = (await detail.json()) as AuditLogDetailDto;
    const original = {
      id: fileId,
      createdBy: harness.seeded!.superAdminUserId,
      bizType: "standalone",
    };
    expect(payload).toMatchObject({
      before: { ...original, expiresAt: null },
      after: { ...original, expiresAt: expect.any(String) },
    });
    expect(JSON.stringify(payload)).not.toMatch(
      /private original contents|https?:|X-Amz-|objectKey/i,
    );
  });

  it("protects all references, even records hidden from the uploader, without a Super Admin override", async () => {
    const { session } = await participant("protected_owner", [
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DELETE,
    ]);
    const id = await upload(session, "in use", "shared-original.txt", { bizType: "standalone" });
    const path = `/api/files/${id}`;
    expect(await (await session.request(path)).json()).toMatchObject({ canDelete: true });
    const recordNo = "RESTRICTED-REFERENCE";
    const created = await admin.json(records, "POST", { recordNo, supplements: [] });
    expect(created.status).toBe(201);
    const { id: recordId } = (await created.json()) as { id: number };
    await harness.db.insert(schema.sysAttachments).values({
      fileId: id,
      entityType: "attachment_example",
      entityId: String(recordId),
      field: "supplements",
      linkedBy: harness.seeded!.superAdminUserId,
      sortOrder: 0,
    });
    const actual = await (await session.request(path)).json();
    expect(actual).toMatchObject({
      associationStatus: "linked",
      canDelete: false,
      references: [],
      referenceCount: 0,
    });
    expect(JSON.stringify(actual)).not.toContain(recordNo);
    for (const user of [session, admin]) {
      const response = await user.json(path, "DELETE");
      expect(response.status).toBe(409);
      const reason = await response.json();
      expect(reason).toMatchObject({ messageKey: "errors.fileInUse" });
      expect(JSON.stringify(reason)).not.toMatch(/RESTRICTED-REFERENCE|supplements|referenceCount/);
    }
    expect(await (await admin.request(path)).json()).toMatchObject({
      expiresAt: null,
      canDelete: false,
      references: [{ recordNo }],
    });
  });

  it("never accepts an unconfirmed upload or a temporary business attachment for manual deletion", async () => {
    const unconfirmed = await upload(admin, "pending", "pending.txt", {
      bizType: "standalone",
      confirm: false,
    });
    const local = await upload(admin, "temporary");
    for (const other of [local, unconfirmed]) {
      expect((await admin.json(`/api/files/${other}`, "DELETE")).status).toBe(404);
    }
  });

  it("retains a confirmed standalone original beyond the 24 hour cleanup deadline and serves its bytes", async () => {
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
    const service = createFileStorageService({ db: harness.db, storage: rustfs.storage });
    await service.purgeExpiredFiles({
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

  it("checks both Permissions on standalone presign and confirmation without restricting business uploads", async () => {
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

  it("requires the declared type and byte count before permanently retaining a standalone upload", async () => {
    const request = (mimeType: string, sizeBytes: number) =>
      admin.json("/api/files/presign-upload", "POST", {
        fileName: "manual.pdf",
        mimeType,
        sizeBytes,
        bizType: "standalone",
      });
    expect((await request("text/plain", 3)).status).toBe(400);
    expect((await request("application/pdf", 20 * 1024 * 1024 + 1)).status).toBe(400);
    const response = await request("application/pdf", 3);
    expect(response.status).toBe(201);
    const { fileId, uploadUrl, headers } = (await response.json()) as PresignUploadResponseDto;
    const path = `/api/files/${fileId}`;
    const confirm = () => admin.json(`${path}/confirm`, "POST");
    expect((await confirm()).status).toBe(400);
    for (const [type, body] of [
      ["application/pdf", "too many bytes"],
      ["text/plain", "abc"],
    ] as const) {
      const put = await fetch(uploadUrl, {
        method: "PUT",
        headers: { ...headers, "Content-Type": type },
        body,
      });
      expect(put.ok).toBe(true);
      expect((await confirm()).status).toBe(400);
      expect((await admin.request(path)).status).toBe(404);
    }
  });

  it("applies file Data Scope across Departments and checks download Permission separately for standalone files", async () => {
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

  it("keeps the file Department after a transfer and returns the localized field with the original record number", async () => {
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

  it("requires a separate file list Permission and shows the uploader their own confirmed temporary file", async () => {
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
          bizType: "general_attachment",
          expiresAt: expect.any(String),
          sizeBytes: 13,
          uploaderName: "list_uploader",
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

  it("counts a shared file once and only shows references readable in the current Department in search and detail", async () => {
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

  it("limits unreferenced file lists and details to temporary and expired uploads of the User or Super Admin", async () => {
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
        { ...file, objectKey: "avatar", bizType: FILE_BIZ_TYPES.USER_AVATAR },
        { ...file, objectKey: "export", bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT },
        { ...file, objectKey: "report", bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT },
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
    const pending = {
      id: expired,
      associationStatus: "pending_cleanup",
      reference: null,
      canDownload: false,
    };
    expect(await list(owner.session)).toMatchObject({ total: 2, items: [pending, active] });
    expect(await list(admin)).toMatchObject({ total: 2, items: [pending, active] });
    expect(await list(coworker.session)).toMatchObject({ total: 0, items: [] });
    expect(await list(owner.session, "pending_cleanup")).toMatchObject({
      total: 1,
      items: [pending],
    });
    expect(await list(admin, "unlinked")).toMatchObject({
      total: 1,
      items: [active],
    });
    for (const { id, associationStatus } of [active, pending]) {
      const path = `/api/files/${id}`;
      for (const user of [owner.session, admin]) {
        const detail = await user.request(path);
        expect(detail.status).toBe(200);
        expect(await detail.json()).toMatchObject({
          id,
          associationStatus,
          references: [],
          referenceCount: 0,
          canDownload: false,
        });
      }
      expect((await coworker.session.request(path)).status).toBe(404);
    }
    for (const { id } of excluded) {
      expect((await owner.session.request(`/api/files/${id}`)).status).toBe(404);
    }
  });

  it("keeps standalone files linked when their references are hidden and counts only readable references", async () => {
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

  it("filters by file source before counting and paging matching files with the same name", async () => {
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

  it("filters and sorts the file list across local midnights using an exclusive end, a literal keyword, format and status", async () => {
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

  it("opens the saved record by number with both same-named files in the submitted order", async () => {
    const body = await upload(admin, "text", "正文.txt");
    const a = await upload(admin, "first");
    const b = await upload(admin, "second");
    const recordNo = "HT-2026-0186";
    const created = await admin.json(records, "POST", {
      recordNo,
      body: [body],
      supplements: [b, a],
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const opened = await admin.request(`${records}/${recordNo}`);
    expect(opened.status).toBe(200);
    expect(await opened.json()).toEqual({
      id,
      recordNo,
      body: [{ id: body, originalName: "正文.txt", mimeType: "text/plain", sizeBytes: 4 }],
      supplements: [
        { id: b, originalName: "材料.txt", mimeType: "text/plain", sizeBytes: 6 },
        { id: a, originalName: "材料.txt", mimeType: "text/plain", sizeBytes: 5 },
      ],
    });
  });

  it("issues a short-lived download for the selected record and field only", async () => {
    const fileId = await upload(admin, "signed attachment");
    const recordNo = "HT-DOWNLOAD";
    const created = await admin.json(records, "POST", { recordNo, supplements: [fileId] });
    expect(created.status).toBe(201);
    const download = (no: string, field = "supplements") =>
      admin.request(`${records}/${no}/${field}/${fileId}/download-url`);
    const start = Date.now();
    const signed = await download(recordNo);
    expect(signed.status).toBe(200);
    const { downloadUrl, expiresAt, expiresInSeconds } =
      (await signed.json()) as FileDownloadUrlResponseDto;
    expect(expiresInSeconds).toBe(300);
    expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(start + 300_000);
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(Date.now() + 300_000);
    expect(new URL(downloadUrl).searchParams.get("X-Amz-Expires")).toBe("300");
    expect(await (await fetch(downloadUrl)).text()).toBe("signed attachment");
    expect((await download(recordNo, "body")).status).toBe(404);
    const other = await admin.json(records, "POST", { recordNo: "HT-OTHER", supplements: [] });
    expect(other.status).toBe(201);
    expect((await download("HT-OTHER")).status).toBe(404);
  });

  it.each([
    ["zh-CN", "正文最多可添加 1 个附件。", "补充材料最多可添加 5 个附件。"],
    [
      "en-US",
      "The main document allows up to 1 attachment.",
      "Supporting documents allow up to 5 attachments.",
    ],
    [
      "ja-JP",
      "本文にはファイルを 1 件まで添付できます。",
      "補足資料にはファイルを 5 件まで添付できます。",
    ],
  ] as const)("reports each field's attachment limit in %s", async (locale, body, supplements) => {
    const res = await admin.json(
      records,
      "POST",
      {
        recordNo: "HT-LIMIT",
        body: [1, 2],
        supplements: [3, 4, 5, 6, 7, 8],
      },
      { "Accept-Language": locale },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      details: [
        { path: ["body"], message: body },
        { path: ["supplements"], message: supplements },
      ],
    });
  });

  it("rolls back the record and keeps the original deadline if any file is ineligible", async () => {
    const recordNo = "HT-RETRY";
    const good = await upload(admin, "keep this");
    const deadline = async () => {
      const confirmed = await admin.json(`/api/files/${good}/confirm`, "POST");
      expect(confirmed.status).toBe(200);
      return ((await confirmed.json()) as { expiresAt: string | null }).expiresAt;
    };
    const expiresAt = await deadline();
    expect(expiresAt).toBeTruthy();

    const other = await participant("other_uploader", [PERMISSIONS.SYSTEM_FILE_UPLOAD]);
    const foreign = await upload(other.session, "private");
    const pending = await admin.json("/api/files/presign-upload", "POST", {
      fileName: "pending.txt",
      mimeType: "text/plain",
      sizeBytes: 2,
    });
    const { fileId: unconfirmed } = (await pending.json()) as PresignUploadResponseDto;
    const expired = await upload(admin, "expired");
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: new Date() })
      .where(eq(schema.sysFiles.id, expired));
    const bound = await upload(admin, "used by another record");
    expect(
      (await admin.json(records, "POST", { recordNo: "HT-BOUND", supplements: [bound] })).status,
    ).toBe(201);

    const storage = createFileStorageService({ db: harness.db, storage: rustfs.storage });
    const report = await storage.createManagedFileFromStream({
      originalName: "report.txt",
      mimeType: "text/plain",
      extension: ".txt",
      bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
      deptId: harness.seeded!.rootDepartment.id,
      createdBy: harness.seeded!.superAdminUserId,
      expiresAt: new Date(Date.now() + 3600000),
      body: Buffer.from("system"),
    });
    for (const invalid of [foreign, unconfirmed, expired, bound, report.id, 999999]) {
      const saved = await admin.json(records, "POST", { recordNo, supplements: [good, invalid] });
      expect(saved.status).toBe(400);
      expect((await admin.request(`${records}/${recordNo}`)).status).toBe(404);
      expect(await deadline()).toBe(expiresAt);
    }
    expect((await admin.json(records, "POST", { recordNo, supplements: [good] })).status).toBe(201);
    expect(await deadline()).toBeNull();
  });

  it("enforces field formats, file size and unique IDs before committing ordered attachments", async () => {
    const recordNo = "HT-FIELD";
    const files = await Promise.all(
      Array.from({ length: 6 }, (_, index) => upload(admin, String(index))),
    );
    const good = files[0]!;
    const zip = await upload(admin, "archive", "extra.zip", { mimeType: "application/zip" });
    const oversized = await upload(admin, "x".repeat(10 * 1024 * 1024 + 1));
    const save = (supplements: number[]) => admin.json(records, "POST", { recordNo, supplements });
    for (const supplements of [[zip], [oversized], [good, good], files]) {
      expect((await save(supplements)).status).toBe(400);
    }
    const forged = await admin.json(records, "POST", {
      recordNo,
      supplements: [good],
      entityType: "notice",
      entityId: "10",
    });
    expect(forged.status).toBe(400);
    expect((await save(files.slice(0, 5))).status).toBe(201);
    expect((await save([])).status).toBe(409);
  });

  it("attributes creation, download, replacement and deletion to both Users during Impersonation without recording the file or signed URL", async () => {
    const target = await participant("impersonated_writer", [
      PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ]);
    const operator = await harness.signIn("admin", "Admin123!");
    const start = await operator.json(`/api/users/${target.id}/impersonate`, "POST");
    expect(start.status).toBe(200);
    operator.applyResponse(start);
    const secretText = "private original contents";
    const fileId = await upload(operator, secretText);
    const recordNo = "HT-AUDIT";
    const created = await operator.json(records, "POST", { recordNo, supplements: [fileId] });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const download = await operator.request(
      `${records}/${recordNo}/supplements/${fileId}/download-url`,
    );
    expect(download.status).toBe(200);
    const revised = await upload(operator, "replacement");
    const path = `${records}/${recordNo}`;
    expect((await operator.json(path, "PATCH", { supplements: [revised] })).status).toBe(200);
    expect((await operator.json(path, "DELETE")).status).toBe(200);
    const logs = await admin.request(`/api/logs/audit?impersonatedOnly=true&userId=${target.id}`);
    expect(logs.status).toBe(200);
    const { items } = (await logs.json()) as { items: AuditLogItemDto[] };
    async function detail(action: string) {
      const entry = items.find((item) => item.action === action);
      expect(entry).toMatchObject({
        userId: target.id,
        impersonatedBy: harness.seeded!.superAdminUserId,
      });
      const response = await admin.request(`/api/logs/audit/${entry!.id}`);
      const { payload } = (await response.json()) as AuditLogDetailDto;
      expect(JSON.stringify(payload)).not.toContain(secretText);
      expect(JSON.stringify(payload)).not.toMatch(/https?:|X-Amz-|objectKey/i);
      return payload;
    }
    expect(await detail("example:attachment:create")).toMatchObject({
      before: { supplements: [] },
      after: { id, recordNo, supplements: [fileId] },
    });
    expect(await detail("system:file:download")).toMatchObject({ after: { id: fileId } });
    expect(await detail("example:attachment:update")).toMatchObject({
      before: { id, recordNo, supplements: [fileId] },
      after: { id, recordNo, supplements: [revised] },
    });
    expect(await detail("example:attachment:delete")).toMatchObject({
      before: { id, recordNo, body: [], supplements: [revised] },
      after: { body: [], supplements: [] },
    });
  });

  it("skips a referenced object even if its expiry metadata makes it a cleanup candidate", async () => {
    const fileId = await upload(admin, "still referenced");
    const saved = await admin.json(records, "POST", { recordNo: "HT-KEEP", supplements: [fileId] });
    expect(saved.status).toBe(201);
    const signed = await admin.request(`/api/files/${fileId}/download-url`);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as { downloadUrl: string };

    // Model a stale deadline independently of the association. Cleanup must check both.
    const now = new Date();
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: now })
      .where(eq(schema.sysFiles.id, fileId));
    const storage = createFileStorageService({ db: harness.db, storage: rustfs.storage });
    const preview = await storage.purgeExpiredFiles({
      now,
      exportCutoff: new Date(0),
      dryRun: true,
    });
    expect(preview.scannedFileCount).toBeGreaterThan(0);
    expect(preview).toMatchObject({
      skippedFileCount: 1,
      failedFileCount: 0,
      deletedObjectCount: 0,
      updatedFileCount: 0,
    });
    expect(await (await fetch(downloadUrl)).text()).toBe("still referenced");
    const result = await storage.purgeExpiredFiles({ now, exportCutoff: new Date(0) });
    expect(result.scannedFileCount).toBe(preview.scannedFileCount);
    expect(result.skippedFileCount).toBe(1);
    expect(await (await fetch(downloadUrl)).text()).toBe("still referenced");
  });

  it("preserves the original if cleanup finds a reference from an unregistered business module", async () => {
    const id = await upload(admin, "hidden reference", "protected.txt", { bizType: "standalone" });
    const path = `/api/files/${id}`;
    const signed = await admin.request(`${path}/download-url`);
    const { downloadUrl } = (await signed.json()) as FileDownloadUrlResponseDto;
    expect((await admin.json(path, "DELETE")).status).toBe(202);
    // Model stale lifecycle data that the normal business save would reject.
    await harness.db.insert(schema.sysAttachments).values({
      fileId: id,
      entityType: "unregistered",
      entityId: "1",
      field: "material",
      linkedBy: harness.seeded!.superAdminUserId,
      sortOrder: 0,
    });
    const storage = createFileStorageService({ db: harness.db, storage: rustfs.storage });
    await storage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) });
    expect(await (await fetch(downloadUrl)).text()).toBe("hidden reference");
    expect(await (await admin.request(path)).json()).toMatchObject({
      id,
      canDelete: false,
      canDownload: false,
      references: [],
    });
  });

  it("keeps a committed attachment through cleanup and rejects a save while its object is being deleted", async () => {
    const kept = await upload(admin, "bound before cleanup");
    const removed = await upload(admin, "claimed by cleanup");
    const saved = await admin.json(records, "POST", { recordNo: "HT-WINNER", supplements: [kept] });
    expect(saved.status).toBe(201);
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const storage = createFileStorageService({
      db: harness.db,
      storage: {
        ...rustfs.storage,
        async deleteObjects(...args) {
          const deleted = await rustfs.storage.deleteObjects(...args);
          entered.resolve();
          await finish.promise;
          return deleted;
        },
      },
    });
    // Advance the cleanup clock only, so the save would still consider the upload valid.
    const cleanup = storage.purgeExpiredFiles({
      now: new Date(Date.now() + 25 * 3600_000),
      exportCutoff: new Date(0),
    });
    try {
      await withTimeout(5000, () => entered.promise);
      const saving = await withTimeout(5000, () =>
        admin.json(records, "POST", { recordNo: "HT-LOSER", supplements: [removed] }),
      );
      expect(saving.status).toBe(400);
    } finally {
      finish.resolve();
      await cleanup;
    }
    expect((await admin.request(`${records}/HT-LOSER`)).status).toBe(404);
    expect((await admin.request(`/api/files/${removed}/download-url`)).status).toBe(404);
    const signed = await admin.request(`${records}/HT-WINNER/supplements/${kept}/download-url`);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as { downloadUrl: string };
    expect(await (await fetch(downloadUrl)).text()).toBe("bound before cleanup");
  });

  it("rechecks the current record Permission for both download routes after the uploader loses access", async () => {
    const recordNo = "HT-PERMISSIONS";
    const { session, roleId } = await participant("uploader_access", [
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ]);
    const fileId = await upload(session, "before revocation");
    const created = await session.json(records, "POST", { recordNo, supplements: [fileId] });
    expect(created.status).toBe(201);
    const detail = `${records}/${recordNo}`;
    const scoped = `${detail}/supplements/${fileId}/download-url`;
    const generic = `/api/files/${fileId}/download-url`;
    expect((await session.request(detail)).status).toBe(200);
    expect((await session.request(scoped)).status).toBe(200);
    const signed = await session.request(generic);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as { downloadUrl: string };

    const grant = (...permissionCodes: PermissionCode[]) =>
      admin.json(`/api/roles/${roleId}`, "PATCH", { permissionCodes });
    expect((await grant(PERMISSIONS.EXAMPLE_ATTACHMENT_READ)).status).toBe(200);
    expect((await session.request(detail)).status).toBe(200);
    expect((await session.request(scoped)).status).toBe(403);
    expect((await session.request(generic)).status).toBe(403);
    expect(
      (await session.json(records, "POST", { recordNo: "HT-READONLY", supplements: [] })).status,
    ).toBe(403);

    expect((await grant(PERMISSIONS.SYSTEM_FILE_DOWNLOAD)).status).toBe(200);
    expect((await session.request(detail)).status).toBe(403);
    expect((await session.request(scoped)).status).toBe(403);
    expect((await session.request(generic)).status).toBe(403);
    expect(await (await fetch(downloadUrl)).text()).toBe("before revocation");
  });

  it("requires the business Data Scope for record creation, detail and both ways to download", async () => {
    const root = harness.seeded!.rootDepartment.id;
    const createdDept = await admin.json("/api/departments", "POST", {
      parentId: root,
      name: "Attachment tests",
      code: "attachment_tests",
      sortOrder: 5,
    });
    expect(createdDept.status).toBe(201);
    const { id: otherDept } = (await createdDept.json()) as { id: number };
    const actor = await participant(
      "scoped_record",
      [
        PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
        PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
        PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      ],
      "CUSTOM",
      root,
      [otherDept],
    );
    expect(
      (await actor.session.json(records, "POST", { recordNo: "HT-INVALID-SCOPE", supplements: [] }))
        .status,
    ).toBe(403);
    expect((await admin.request(`${records}/HT-INVALID-SCOPE`)).status).toBe(404);

    const fileId = await upload(admin, "root record");
    const recordNo = "HT-DEPARTMENT";
    expect((await admin.json(records, "POST", { recordNo, supplements: [fileId] })).status).toBe(
      201,
    );
    const detail = `${records}/${recordNo}`;
    const scoped = `${detail}/supplements/${fileId}/download-url`;
    const generic = `/api/files/${fileId}/download-url`;
    expect((await actor.session.request(detail)).status).toBe(404);
    expect((await actor.session.request(scoped)).status).toBe(404);
    expect((await actor.session.request(generic)).status).toBe(403);
    expect(
      (
        await admin.json(`/api/roles/${actor.roleId}`, "PATCH", {
          dataScope: "DEPT",
          customDeptIds: [],
        })
      ).status,
    ).toBe(200);
    expect((await actor.session.request(detail)).status).toBe(200);
    expect((await actor.session.request(scoped)).status).toBe(200);
    expect((await actor.session.request(generic)).status).toBe(200);
  });

  it("saves only submitted attachment fields, honoring order, replacements and explicit empty selections", async () => {
    const recordNo = "HT-PATCH";
    const detail = `${records}/${recordNo}`;
    const [a, b, c, revised] = await Promise.all(
      ["A", "B", "C", "revision"].map((content) => upload(admin, content)),
    );
    const created = await admin.json(records, "POST", { recordNo, body: [a], supplements: [b, c] });
    expect(created.status).toBe(201);
    expect((await admin.json(detail, "PATCH", { supplements: [c, b] })).status).toBe(200);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: a }],
      supplements: [{ id: c }, { id: b }],
    });
    expect((await admin.json(detail, "PATCH", { body: [revised] })).status).toBe(200);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: revised }],
      supplements: [{ id: c }, { id: b }],
    });
    expect((await admin.request(`/api/files/${a}/download-url`)).status).toBe(404);
    expect((await admin.json(detail, "PATCH", { supplements: [] })).status).toBe(200);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: revised }],
      supplements: [],
    });
    expect((await admin.request(`${detail}/body/${revised}/download-url`)).status).toBe(200);
    expect((await admin.request(`/api/files/${b}/download-url`)).status).toBe(404);
  });

  it("keeps a second reference outside the editor's Data Scope until its record is deleted", async () => {
    const { session: owner } = await participant("visible_example", [
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ]);
    const fileId = await upload(owner, "shared");
    const visible = `${records}/HT-05-VISIBLE`;
    const hidden = `${records}/HT-05-HIDDEN`;
    expect(
      (
        await owner.json(records, "POST", {
          recordNo: "HT-05-VISIBLE",
          body: [fileId],
          supplements: [],
        })
      ).status,
    ).toBe(201);
    const other = await admin.json(records, "POST", { recordNo: "HT-05-HIDDEN", supplements: [] });
    const { id } = (await other.json()) as { id: number };
    // A trusted business process supplies this second reference. The editor cannot
    // attach an already-used file to another record just by knowing its ID.
    await harness.db.insert(schema.sysAttachments).values({
      entityType: "attachment_example",
      entityId: String(id),
      field: "supplements",
      fileId,
      sortOrder: 0,
      linkedBy: harness.seeded!.superAdminUserId,
    });
    const hiddenDownload = `${hidden}/supplements/${fileId}/download-url`;
    expect((await owner.request(hidden)).status).toBe(404);
    expect((await owner.json(visible, "PATCH", { body: [] })).status).toBe(200);
    expect((await owner.request(`/api/files/${fileId}/download-url`)).status).toBe(403);
    const storage = createFileStorageService({ db: harness.db, storage: rustfs.storage });
    const cleanup = () => storage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) });
    await cleanup();
    const signed = await admin.request(hiddenDownload);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as { downloadUrl: string };
    expect(await (await fetch(downloadUrl)).text()).toBe("shared");
    // Deletion locks the scoped record first. An unavailable file must roll the record back too.
    await harness.db.transaction(async (tx) => {
      await tx
        .select({ id: schema.sysFiles.id })
        .from(schema.sysFiles)
        .where(eq(schema.sysFiles.id, fileId))
        .for("update");
      expect((await admin.json(hidden, "DELETE")).status).toBe(400);
    });
    expect(await (await admin.request(hidden)).json()).toMatchObject({
      supplements: [{ id: fileId }],
    });
    expect((await admin.request(hiddenDownload)).status).toBe(200);
    expect((await admin.json(hidden, "DELETE")).status).toBe(200);
    expect((await admin.request(hidden)).status).toBe(404);
    expect((await admin.request(hiddenDownload)).status).toBe(404);
    expect((await owner.request(`/api/files/${fileId}/download-url`)).status).toBe(404);
    expect(await (await fetch(downloadUrl)).text()).toBe("shared");
    await cleanup();
    expect((await fetch(downloadUrl)).status).toBe(404);
  });

  it("lets another editor retain originals but rolls back invalid replacements, rechecking Permission and Data Scope", async () => {
    const { session, roleId } = await participant(
      "other_editor",
      [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_UPLOAD],
      "ALL",
    );
    const recordNo = "HT-EDITOR";
    const detail = `${records}/${recordNo}`;
    const a = await upload(admin, "original");
    const b = await upload(admin, "1");
    const c = await upload(admin, "2");
    const created = await admin.json(records, "POST", { recordNo, body: [a], supplements: [b, c] });
    expect(created.status).toBe(201);
    const original = await (await session.request(detail)).json();
    const replace = (body: number[]) =>
      session.json(detail, "PATCH", { body, supplements: [c, b] });
    expect((await replace([])).status).toBe(403);
    expect((await session.json(detail, "DELETE")).status).toBe(403);

    const role = `/api/roles/${roleId}`;
    expect(
      (
        await admin.json(role, "PATCH", {
          dataScope: "SELF",
          permissionCodes: [
            PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
            PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
            PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE,
            PERMISSIONS.SYSTEM_FILE_UPLOAD,
          ],
        })
      ).status,
    ).toBe(200);
    expect((await replace([])).status).toBe(404);
    expect((await session.json(detail, "DELETE")).status).toBe(404);
    expect((await admin.json(role, "PATCH", { dataScope: "ALL" })).status).toBe(200);
    const next = await upload(session, "revised");
    const oversized = await upload(session, "a".repeat(5 * 1024 * 1024 + 1));
    const csv = await upload(session, "x,y", "data.csv", { mimeType: "text/csv" });
    const other = await upload(admin, "belongs to another User");
    for (const invalid of [[next, next], [csv], [oversized], [other], [c]]) {
      expect((await replace(invalid)).status).toBe(400);
      expect(await (await session.request(detail)).json()).toEqual(original);
    }
    expect((await admin.request(`${detail}/body/${a}/download-url`)).status).toBe(200);
    expect((await replace([next])).status).toBe(200);
    expect(await (await session.request(detail)).json()).toMatchObject({
      body: [{ id: next }],
      supplements: [{ id: c }, { id: b }],
    });
  });

  it("rejects both candidate queries and new references when a field disables file selection", async () => {
    const recordNo = "HT-LOCAL-ONLY";
    const local = await upload(admin, "local");
    const original = await upload(admin, "existing", "disabled.txt", { bizType: "standalone" });
    const created = await admin.json(records, "POST", { recordNo, supplements: [local] });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const actor = await harness.authzService.getSnapshot(harness.seeded!.superAdminUserId);
    const rule = { ...attachmentExample.fields.supplements, allowFileSelection: false };
    const disabled = { ...attachmentExample, fields: { supplements: rule } };
    const invalid = { status: 400, messageKey: "errors.invalidAttachmentSelection" };
    await expect(
      listFileCandidates(harness.db, actor, rule, { page: 1, pageSize: 10 }),
    ).rejects.toMatchObject(invalid);
    await expect(
      harness.db.transaction(async (tx) => {
        const { attachmentExamples } = schema;
        await tx
          .select()
          .from(attachmentExamples)
          .where(eq(attachmentExamples.id, id))
          .for("update");
        await syncAttachments(tx, disabled, String(id), { supplements: [original] }, actor);
      }),
    ).rejects.toMatchObject(invalid);
    expect(await (await admin.request(`${records}/${recordNo}`)).json()).toMatchObject({
      supplements: [{ id: local }],
    });
  });

  it("mixes same-name standalone and local supplements in field order, rolling back invalid edits", async () => {
    const recordNo = "HT-MULTI";
    const detail = `${records}/${recordNo}`;
    const name = "mixed-orders.csv";
    const csv = { bizType: "standalone", mimeType: "text/csv" } as const;
    const a = await upload(admin, "a,1", name, csv);
    const b = await upload(admin, "b,2", name, csv);
    const local = await upload(admin, "c,3", name, { mimeType: "text/csv" });
    const candidates = `${records}/supplements/candidates?keyword=mixed-orders&fileType=.csv&pageSize=1`;
    for (const [page, id] of [
      [1, b],
      [2, a],
    ]) {
      expect(await (await admin.request(`${candidates}&page=${page}`)).json()).toMatchObject({
        total: 2,
        page,
        items: [{ id, originalName: name }],
      });
    }
    const saved = await admin.json(records, "POST", { recordNo, supplements: [b, local, a] });
    expect(saved.status).toBe(201);
    const read = async () => (await admin.request(detail)).json();
    const before = await read();
    expect(before).toMatchObject({ supplements: [{ id: b }, { id: local }, { id: a }] });

    const next = await upload(admin, "next");
    const extra = await upload(admin, "sixth");
    const max = 10 * 1024 * 1024;
    const atLimit = await upload(admin, "1".repeat(max), "mixed-limit.csv", csv);
    const tooLarge = await upload(admin, "1".repeat(max + 1), "mixed-large.csv", csv);
    const archive = await upload(admin, "zip", "mixed-archive.zip", {
      mimeType: "application/zip",
      bizType: "standalone",
    });
    expect(
      await (await admin.request(`${records}/supplements/candidates?keyword=mixed-`)).json(),
    ).toMatchObject({
      total: 3,
      items: [{ id: atLimit }, { id: b }, { id: a }],
    });
    for (const supplements of [
      [a, a],
      [local, tooLarge],
      [archive],
      [a, local, b, next, atLimit, extra],
    ]) {
      const rejected = await admin.json(detail, "PATCH", { body: [next], supplements });
      expect(rejected.status).toBe(400);
      expect(await read()).toEqual(before);
    }
    const ordered = [a, next, local, atLimit, b];
    expect((await admin.json(detail, "PATCH", { supplements: ordered })).status).toBe(200);
    expect(await read()).toMatchObject({ supplements: ordered.map((id) => ({ id })) });
    expect((await admin.json(detail, "DELETE")).status).toBe(200);
    for (const id of [a, b, atLimit]) {
      expect(await (await admin.request(`/api/files/${id}`)).json()).toMatchObject({
        associationStatus: "unlinked",
        expiresAt: null,
        canDownload: true,
      });
    }
    expect((await admin.request(`/api/files/${local}/download-url`)).status).toBe(404);
  });

  it("restricts candidates before pagination by field, file Data Scope and target record Permission", async () => {
    const permissions = [
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
    ];
    const { session, roleId } = await participant("candidate_reader", permissions, "DEPT");
    const { session: author } = await participant("candidate_author", [
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
    ]);
    const name = "Guide_100%.TXT";
    const standalone = { bizType: "standalone" } as const;
    const a = await upload(author, "first", name, standalone);
    const b = await upload(author, "second", name, standalone);
    await upload(author, "local", name);
    await upload(author, "pending", name, { ...standalone, confirm: false });
    await upload(author, "x".repeat(5 * 1024 * 1024 + 1), name, standalone);
    await upload(author, "csv", "Guide_100%.csv", { ...standalone, mimeType: "text/csv" });
    await upload(author, "wrong name", "GuideA100x.txt", standalone);
    const candidates = `${records}/body/candidates?keyword=Guide_100%25&pageSize=1`;
    const page = async (suffix = "") => (await session.request(candidates + suffix)).json();
    expect(await page()).toMatchObject({
      total: 2,
      page: 1,
      pageSize: 1,
      items: [
        {
          id: b,
          originalName: name,
          mimeType: "text/plain",
          sizeBytes: 6,
          uploaderName: "candidate_author",
          createdAt: expect.any(String),
        },
      ],
    });
    expect(await page("&page=2&fileType=.txt")).toMatchObject({ total: 2, items: [{ id: a }] });
    expect(await page("&fileType=.csv")).toMatchObject({ total: 0, items: [] });
    const reuse = { recordNo: "HT-REUSE-ONLY", supplements: [a, b] };
    expect((await session.json(records, "POST", reuse)).status).toBe(201);
    expect(await (await admin.request(`${records}/${reuse.recordNo}`)).json()).toMatchObject({
      supplements: [{ id: a }, { id: b }],
    });
    const recordNo = "HT-CANDIDATES";
    expect((await admin.json(records, "POST", { recordNo, supplements: [] })).status).toBe(201);
    const edit = `${candidates}&recordNo=${recordNo}`;
    expect((await session.request(edit)).status).toBe(403);
    const grant = async (permissionCodes: PermissionCode[], dataScope: DataScope) => {
      const res = await admin.json(`/api/roles/${roleId}`, "PATCH", { permissionCodes, dataScope });
      expect(res.status).toBe(200);
    };
    const update = [...permissions.slice(0, 2), PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE];
    await grant(update, "DEPT");
    expect((await session.request(candidates)).status).toBe(403);
    expect(await (await session.request(edit)).json()).toMatchObject({ total: 2 });
    await grant([...permissions, ...update.slice(-1)], "SELF");
    expect(await page()).toMatchObject({ total: 0, items: [] });
    expect((await session.request(edit)).status).toBe(404);
    for (const missing of [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]) {
      await grant(
        permissions.filter((code) => code !== missing),
        "DEPT",
      );
      expect((await session.request(candidates)).status).toBe(403);
    }
  });

  it("reuses one standalone original across Departments and records, attributing each change to the editor", async () => {
    const department = await admin.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "Publishing",
      code: "publishing",
      sortOrder: 2,
    });
    expect(department.status).toBe(201);
    const { id: deptId } = (await department.json()) as { id: number };
    const author = await participant(
      "manual_author",
      [
        PERMISSIONS.SYSTEM_FILE_LIST,
        PERMISSIONS.SYSTEM_FILE_UPLOAD,
        PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      ],
      "SELF",
      deptId,
    );
    const { session, id: editorId } = await participant(
      "manual_editor",
      [
        PERMISSIONS.SYSTEM_FILE_LIST,
        PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
        PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
        PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
        PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
        PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE,
      ],
      "ALL",
    );
    const original = "one private original";
    const name = "reuse-manual.pdf";
    const id = await upload(author.session, original, name, {
      bizType: "standalone",
      mimeType: "application/pdf",
    });
    const file = `/api/files/${id}`;
    const source = await author.session.request(`${file}/download-url`);
    const { downloadUrl: sourceUrl } = (await source.json()) as FileDownloadUrlResponseDto;
    const candidates = async () =>
      (await session.request(`${records}/body/candidates?keyword=${name}`)).json();
    for (const recordNo of ["HT-BOOK-1", "HT-BOOK-2"]) {
      expect(await candidates()).toMatchObject({
        total: 1,
        items: [{ id, uploaderName: "manual_author" }],
      });
      const saved = await session.json(records, "POST", { recordNo, body: [id], supplements: [] });
      expect(saved.status).toBe(201);
      expect(await (await session.request(`${records}/${recordNo}`)).json()).toMatchObject({
        body: [{ id, originalName: name }],
      });
    }
    expect(await (await session.request(`/api/files?keyword=${name}`)).json()).toMatchObject({
      total: 1,
      items: [{ id, uploaderName: "manual_author", associationStatus: "linked" }],
    });
    expect(await (await session.request(file)).json()).toMatchObject({
      referenceCount: 2,
      references: [{ recordNo: "HT-BOOK-1" }, { recordNo: "HT-BOOK-2" }],
    });
    const first = `${records}/HT-BOOK-1`;
    const second = `${records}/HT-BOOK-2`;
    expect((await session.json(first, "PATCH", { body: [] })).status).toBe(200);
    expect((await session.request(`${first}/body/${id}/download-url`)).status).toBe(404);
    expect((await session.request(`${second}/supplements/${id}/download-url`)).status).toBe(404);
    const signed = await session.request(`${second}/body/${id}/download-url`);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as FileDownloadUrlResponseDto;
    expect(new URL(downloadUrl).pathname).toBe(new URL(sourceUrl).pathname);
    expect(await (await fetch(downloadUrl)).text()).toBe(original);
    expect((await session.json(second, "DELETE")).status).toBe(200);
    expect(await (await author.session.request(file)).json()).toMatchObject({
      id,
      uploaderName: "manual_author",
      deptName: "Publishing",
      expiresAt: null,
      associationStatus: "unlinked",
      references: [],
    });
    expect(await candidates()).toMatchObject({ total: 1, items: [{ id }] });
    const logs = await admin.request(`/api/logs/audit?userId=${editorId}`);
    const { items } = (await logs.json()) as { items: AuditLogItemDto[] };
    for (const [action, expected] of [
      ["example:attachment:create", { after: { body: [id] } }],
      ["example:attachment:update", { before: { body: [id] }, after: { body: [] } }],
      ["example:attachment:delete", { before: { body: [id] } }],
      [
        "system:file:download",
        {
          after: {
            id,
            bizType: "standalone",
            attachment: { recordNo: "HT-BOOK-2", field: "body" },
          },
        },
      ],
    ] as const) {
      const entry = items.find((item) => item.action === action && item.hasDiff);
      expect(entry).toMatchObject({ userId: editorId });
      const detail = await admin.request(`/api/logs/audit/${entry!.id}`);
      const { payload } = (await detail.json()) as AuditLogDetailDto;
      expect(payload).toMatchObject(expected);
      expect(JSON.stringify(payload)).not.toContain(original);
      expect(JSON.stringify(payload)).not.toMatch(/https?:|X-Amz-|objectKey/i);
    }
  });

  it("protects a partially visible field without blocking independent changes or deleting the original", async () => {
    const { session, roleId } = await participant("partial_record", [
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ]);
    const recordNo = "HT-PARTIAL";
    const detail = `${records}/${recordNo}`;
    const local = await upload(session, "local");
    const body = await upload(session, "body");
    const hidden = await upload(admin, "private", "restricted.txt", { bizType: "standalone" });
    const saved = await session.json(records, "POST", { recordNo, supplements: [local] });
    expect(saved.status).toBe(201);
    expect((await admin.json(detail, "PATCH", { supplements: [local, hidden] })).status).toBe(200);
    const open = async () => (await session.request(detail)).json();
    const download = `${detail}/supplements/${hidden}/download-url`;
    const restricted = await open();
    expect(restricted).toMatchObject({
      body: [],
      supplements: [{ id: local }],
      restrictedFields: ["supplements"],
    });
    expect(JSON.stringify(restricted)).not.toContain("restricted.txt");
    expect((await session.request(download)).status).toBe(403);
    expect((await session.request(`${detail}/supplements/${local}/download-url`)).status).toBe(200);
    const replace = await session.json(detail, "PATCH", { body: [body], supplements: [local] });
    expect(replace.status).toBe(403);
    expect(await open()).toEqual(restricted);
    expect((await session.json(detail, "PATCH", { body: [body] })).status).toBe(200);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: body }],
      supplements: [{ id: local }, { id: hidden }],
    });
    const role = `/api/roles/${roleId}`;
    expect((await admin.json(role, "PATCH", { dataScope: "ALL" })).status).toBe(200);
    expect((await session.request(download)).status).toBe(200);
    expect((await session.json(detail, "PATCH", { supplements: [hidden, local] })).status).toBe(
      200,
    );
    expect(await open()).toMatchObject({ supplements: [{ id: hidden }, { id: local }] });
    expect((await admin.json(role, "PATCH", { dataScope: "SELF" })).status).toBe(200);
    expect((await session.json(detail, "DELETE")).status).toBe(200);
    expect((await session.request(detail)).status).toBe(404);
    expect(await (await admin.request(`/api/files/${hidden}`)).json()).toMatchObject({
      associationStatus: "unlinked",
      expiresAt: null,
    });
  });

  it("rechecks new file eligibility on save and rolls the entire change back after revocation", async () => {
    const permissions = [
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ];
    const { session, roleId } = await participant("reuse_revocation", permissions, "ALL");
    const original = await upload(admin, "first", "source.txt", { bizType: "standalone" });
    const replacement = await upload(admin, "next", "revision.txt", { bizType: "standalone" });
    const local = await upload(admin, "other field");
    const recordNo = "HT-REVOCATION";
    const detail = `${records}/${recordNo}`;
    expect(
      (await admin.json(records, "POST", { recordNo, body: [original], supplements: [local] }))
        .status,
    ).toBe(201);
    const before = await (await admin.request(detail)).json();
    const patch = (id: number) => session.json(detail, "PATCH", { body: [id], supplements: [] });
    for (const missing of [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]) {
      const role = `/api/roles/${roleId}`;
      const query = `${records}/body/candidates?recordNo=${recordNo}&keyword=revision.txt`;
      expect(await (await session.request(query)).json()).toMatchObject({
        total: 1,
        items: [{ id: replacement }],
      });
      const permissionCodes = permissions.filter((code) => code !== missing);
      expect((await admin.json(role, "PATCH", { permissionCodes })).status).toBe(200);
      expect((await session.request(query)).status).toBe(403);
      const rejected = await patch(replacement);
      expect(rejected.status).toBe(403);
      expect(await rejected.json()).toMatchObject({ messageKey: "errors.attachmentUnavailable" });
      expect((await session.json(detail, "PATCH", { body: [original] })).status).toBe(200);
      expect((await session.request(`${detail}/body/${original}/download-url`)).status).toBe(
        missing === PERMISSIONS.SYSTEM_FILE_DOWNLOAD ? 403 : 200,
      );
      expect(await (await admin.request(detail)).json()).toEqual(before);
      expect((await admin.json(role, "PATCH", { permissionCodes: permissions })).status).toBe(200);
    }
    const tooLarge = await upload(admin, "a".repeat(5 * 1024 * 1024 + 1), "large.txt", {
      bizType: "standalone",
    });
    const csv = await upload(admin, "csv", "sheet.csv", {
      bizType: "standalone",
      mimeType: "text/csv",
    });
    expect((await patch(tooLarge)).status).toBe(400);
    expect((await patch(csv)).status).toBe(400);
    const grant = await admin.json(`/api/roles/${roleId}`, "PATCH", { dataScope: "SELF" });
    expect(grant.status).toBe(200);
    const create = () =>
      session.json(records, "POST", {
        recordNo: "HT-DENIED",
        body: [replacement],
        supplements: [],
      });
    expect((await create()).status).toBe(403);
    expect((await admin.request(`${records}/HT-DENIED`)).status).toBe(404);
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: new Date() })
      .where(eq(schema.sysFiles.id, replacement));
    const unavailable = await admin.json(detail, "PATCH", { body: [replacement], supplements: [] });
    expect(unavailable.status).toBe(400);
    expect(await (await admin.request(detail)).json()).toEqual(before);
    expect(
      await (await admin.request(`${records}/body/candidates?keyword=revision.txt`)).json(),
    ).toMatchObject({
      total: 0,
      items: [],
    });
  });
});
