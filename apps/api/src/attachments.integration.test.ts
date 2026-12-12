import { schema } from "@workspace/db";
import {
  FILE_BIZ_TYPES,
  PERMISSIONS,
  type DataScope,
  type PermissionCode,
} from "@workspace/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withTimeout } from "./lib/async-utils";
import type { AuditLogDetailDto, AuditLogItemDto } from "./modules/logs/schema";
import { createFileStorageService, type PresignUploadResponseDto } from "./modules/storage";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "./test-utils/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "./test-utils/rustfs";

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

  async function upload(
    session: TestSession,
    contents: string,
    fileName = "材料.txt",
    mimeType = "text/plain",
  ) {
    const body = Buffer.from(contents);
    const presigned = await session.json("/api/files/presign-upload", "POST", {
      fileName,
      mimeType,
      sizeBytes: body.length,
    });
    expect(presigned.status).toBe(201);
    const { fileId, uploadUrl, headers } = (await presigned.json()) as PresignUploadResponseDto;
    expect((await fetch(uploadUrl, { method: "PUT", headers, body })).ok).toBe(true);
    const confirmed = await session.json(`/api/files/${fileId}/confirm`, "POST");
    expect(confirmed.status).toBe(200);
    return fileId;
  }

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
    const download = (no: string) =>
      admin.request(`${records}/${no}/supplements/${fileId}/download-url`);
    const signed = await download(recordNo);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as { downloadUrl: string };
    expect(await (await fetch(downloadUrl)).text()).toBe("signed attachment");
    const other = await admin.json(records, "POST", { recordNo: "HT-OTHER", supplements: [] });
    expect(other.status).toBe(201);
    expect((await download("HT-OTHER")).status).toBe(404);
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
    const zip = await upload(admin, "archive", "extra.zip", "application/zip");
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
    const result = await storage.purgeExpiredFiles({ now, exportCutoff: new Date(0) });
    expect(result.skippedFileCount).toBeGreaterThan(0);
    expect(await (await fetch(downloadUrl)).text()).toBe("still referenced");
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
    const csv = await upload(session, "x,y", "data.csv", "text/csv");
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
});
