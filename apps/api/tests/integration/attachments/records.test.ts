import { schema } from "@workspace/db";
import { FILE_BIZ_TYPES, PERMISSIONS, type PermissionCode } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { describe, expect } from "vitest";

import type { AuditLogDetailDto, AuditLogItemDto } from "../../../src/modules/logs/schema";
import type {
  FileDownloadUrlResponseDto,
  PresignUploadResponseDto,
} from "../../../src/modules/storage";
import { attachmentTest as it, records } from "../../support/attachments";
import { uploadAttachment as upload, zipSample } from "../../support/file-upload";

describe("Business record attachments", () => {
  it("rejects a stale attachment selection without expiring the first editor's File", async ({
    admin,
    harness,
  }) => {
    const recordNo = "HT-CONCURRENT";
    const first = await upload(admin, "first");
    const second = await upload(admin, "second");
    const path = records + "/" + recordNo;
    expect((await admin.json(records, "POST", { recordNo, supplements: [] })).status).toBe(201);
    expect((await admin.json(path, "PATCH", { supplements: [first] })).status).toBe(400);
    expect(
      (await admin.json(path, "PATCH", { expected: { body: [] }, supplements: [first] })).status,
    ).toBe(400);
    const save = (id: number) =>
      admin.json(path, "PATCH", { expected: { supplements: [] }, supplements: [id] });
    expect((await save(first)).status).toBe(200);
    expect((await save(second)).status).toBe(409);
    expect(await (await admin.request(path)).json()).toMatchObject({
      supplements: [{ id: first }],
    });
    const [file] = await harness.db
      .select({ expiresAt: schema.sysFiles.expiresAt })
      .from(schema.sysFiles)
      .where(eq(schema.sysFiles.id, first));
    expect(file?.expiresAt).toBeNull();
    const retry = await admin.json(path, "PATCH", {
      expected: { supplements: [first] },
      supplements: [first, second],
    });
    expect(retry.status).toBe(200);
    expect(await (await admin.request(path)).json()).toMatchObject({
      supplements: [{ id: first }, { id: second }],
    });
  });

  it("opens the saved record by number with both same-named files in the submitted order", async ({
    admin,
  }) => {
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

  it("issues a short-lived download for the selected record and field only", async ({ admin }) => {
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

  it.for([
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
  ] as const)(
    "reports each field's attachment limit in %s",
    async ([locale, body, supplements], { admin }) => {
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
    },
  );

  it("rolls back the record and keeps the original deadline if any file is ineligible", async ({
    admin,
    participant,
    harness,
    storage,
  }) => {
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

    const report = await storage.createManagedFileFromStream({
      originalName: "report.txt",
      mimeType: "text/plain",
      extension: ".txt",
      bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
      importModule: "users",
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

  it("enforces field formats, file size and unique IDs before committing ordered attachments", async ({
    admin,
  }) => {
    const recordNo = "HT-FIELD";
    const files = await Promise.all(
      Array.from({ length: 6 }, (_, index) => upload(admin, String(index))),
    );
    const good = files[0]!;
    const zip = await upload(admin, zipSample, "extra.zip", { mimeType: "application/zip" });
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

  it("attributes creation, preview, download, replacement and deletion to both Users during Impersonation without recording the file or signed URL", async ({
    admin,
    participant,
    harness,
  }) => {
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
    const preview = await operator.request(
      `${records}/${recordNo}/supplements/${fileId}/preview-url`,
    );
    expect(preview.status).toBe(200);
    expect(
      (await operator.request(`${records}/${recordNo}/body/${fileId}/preview-url`)).status,
    ).toBe(404);
    expect((await operator.request(`/api/files/${fileId}/preview-url`)).status).toBe(403);
    const download = await operator.request(
      `${records}/${recordNo}/supplements/${fileId}/download-url`,
    );
    expect(download.status).toBe(200);
    const revised = await upload(operator, "replacement");
    const path = `${records}/${recordNo}`;
    expect(
      (
        await operator.json(path, "PATCH", {
          expected: { supplements: [fileId] },
          supplements: [revised],
        })
      ).status,
    ).toBe(200);
    expect((await operator.json(path, "DELETE")).status).toBe(200);
    const logs = await admin.request(`/api/logs/audit?impersonatedOnly=true&userId=${target.id}`);
    expect(logs.status).toBe(200);
    const { items } = (await logs.json()) as { items: AuditLogItemDto[] };
    async function detail(action: string) {
      const entry = items.find((item) => item.action === action && item.statusCode < 400);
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
    expect(await detail("system:file:preview")).toMatchObject({
      after: { id: fileId, attachment: { recordNo, field: "supplements" } },
    });
    expect(items.filter((item) => item.action === "system:file:download")).toHaveLength(1);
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

  it("rechecks the current record Permission for both download routes after the uploader loses access", async ({
    admin,
    participant,
  }) => {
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

  it("requires the business Data Scope for record creation, detail and both ways to download", async ({
    admin,
    participant,
    harness,
  }) => {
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

  it("saves only submitted attachment fields, honoring order, replacements and explicit empty selections", async ({
    admin,
  }) => {
    const recordNo = "HT-PATCH";
    const detail = `${records}/${recordNo}`;
    const [a, b, c, revised] = await Promise.all(
      ["A", "B", "C", "revision"].map((content) => upload(admin, content)),
    );
    const created = await admin.json(records, "POST", { recordNo, body: [a], supplements: [b, c] });
    expect(created.status).toBe(201);
    expect(
      (
        await admin.json(detail, "PATCH", {
          expected: { supplements: [b, c] },
          supplements: [c, b],
        })
      ).status,
    ).toBe(200);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: a }],
      supplements: [{ id: c }, { id: b }],
    });
    expect(
      (await admin.json(detail, "PATCH", { expected: { body: [a] }, body: [revised] })).status,
    ).toBe(200);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: revised }],
      supplements: [{ id: c }, { id: b }],
    });
    expect((await admin.request(`/api/files/${a}/download-url`)).status).toBe(404);
    expect(
      (await admin.json(detail, "PATCH", { expected: { supplements: [c, b] }, supplements: [] }))
        .status,
    ).toBe(200);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: revised }],
      supplements: [],
    });
    expect((await admin.request(`${detail}/body/${revised}/download-url`)).status).toBe(200);
    expect((await admin.request(`/api/files/${b}/download-url`)).status).toBe(404);
  });

  it("keeps a second reference outside the editor's Data Scope until its record is deleted", async ({
    admin,
    participant,
    harness,
    storage,
  }) => {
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
    expect(
      (await owner.json(visible, "PATCH", { expected: { body: [fileId] }, body: [] })).status,
    ).toBe(200);
    expect((await owner.request(`/api/files/${fileId}/download-url`)).status).toBe(403);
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

  it("lets another editor retain originals but rolls back invalid replacements, rechecking Permission and Data Scope", async ({
    admin,
    participant,
  }) => {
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
      session.json(detail, "PATCH", {
        expected: { body: [a], supplements: [b, c] },
        body,
        supplements: [c, b],
      });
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
});
