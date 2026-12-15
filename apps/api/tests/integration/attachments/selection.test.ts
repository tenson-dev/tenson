import { schema } from "@workspace/db";
import { attachmentExamples } from "@workspace/db/examples";
import { PERMISSIONS, type DataScope, type PermissionCode } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { describe, expect } from "vitest";

import { attachmentExample } from "../../../src/modules/attachment-examples/definition";
import { listFileCandidates } from "../../../src/modules/attachments/candidates";
import { syncAttachments } from "../../../src/modules/attachments/service";
import type { AuditLogDetailDto, AuditLogItemDto } from "../../../src/modules/logs/schema";
import type { FileDownloadUrlResponseDto } from "../../../src/modules/storage";
import { attachmentTest as it, records } from "../../support/attachments";
import { uploadAttachment as upload, zipSample } from "../../support/file-upload";

describe("Selecting and saving existing files", () => {
  it("filters Office originals by field and downloads saved documents in order", async ({
    admin,
  }) => {
    const recordNo = "OFFICE-09";
    const detail = `${records}/${recordNo}`;
    const officeHeader = Buffer.from("d0cf11e0a1b11ae1", "hex");
    const contract = Buffer.concat([officeHeader, Buffer.from("contract")]);
    const slides = Buffer.concat([officeHeader, Buffer.from("slides")]);
    const revision = zipSync({
      "[Content_Types].xml": strToU8(
        '<Types><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
      ),
      "ppt/presentation.xml": strToU8("<p:presentation/>"),
    });
    const doc = await upload(admin, contract, "office.DOC", {
      bizType: "standalone",
      mimeType: "application/msword",
    });
    const ppt = await upload(admin, slides, "office.ppt", {
      bizType: "standalone",
      mimeType: "application/vnd.ms-powerpoint",
    });
    const pptx = await upload(admin, revision, "office.pptx", {
      mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    });
    for (const [extension, id] of [
      [".doc", doc],
      [".ppt", ppt],
      [".pptx", pptx],
    ] as const) {
      const query = `?keyword=office&fileType=${extension}`;
      expect(await (await admin.request(`/api/files${query}`)).json()).toMatchObject({
        total: 1,
        items: [{ id }],
      });
      for (const field of ["body", "supplements"]) {
        const eligible = id === doc || (id === ppt && field === "supplements");
        const response = await admin.request(`${records}/${field}/candidates${query}`);
        expect(await response.json()).toMatchObject(
          eligible ? { total: 1, items: [{ id }] } : { total: 0, items: [] },
        );
      }
    }
    const saved = await admin.json(records, "POST", {
      recordNo,
      body: [doc],
      supplements: [pptx, ppt],
    });
    expect(saved.status).toBe(201);
    expect(
      (await admin.json(detail, "PATCH", { expected: { body: [doc] }, body: [ppt] })).status,
    ).toBe(400);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: doc, originalName: "office.DOC" }],
      supplements: [
        { id: pptx, originalName: "office.pptx" },
        { id: ppt, originalName: "office.ppt" },
      ],
    });
    for (const [field, id, contents] of [
      ["body", doc, contract],
      ["supplements", pptx, revision],
      ["supplements", ppt, slides],
    ] as const) {
      const signed = await admin.request(`${detail}/${field}/${id}/download-url`);
      expect(signed.status).toBe(200);
      const { downloadUrl } = (await signed.json()) as FileDownloadUrlResponseDto;
      expect(Buffer.from(await (await fetch(downloadUrl)).arrayBuffer())).toEqual(
        Buffer.from(contents),
      );
    }
  });

  it("rejects both candidate queries and new references when a field disables file selection", async ({
    admin,
    harness,
  }) => {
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
        await tx
          .select()
          .from(attachmentExamples)
          .where(eq(attachmentExamples.id, id))
          .for("update");
        await syncAttachments(tx, disabled, String(id), { supplements: [original] }, actor, {
          expected: { supplements: [local] },
        });
      }),
    ).rejects.toMatchObject(invalid);
    expect(await (await admin.request(`${records}/${recordNo}`)).json()).toMatchObject({
      supplements: [{ id: local }],
    });
  });

  it("mixes same-name standalone and local supplements in field order, rolling back invalid edits", async ({
    admin,
  }) => {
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
    const archive = await upload(admin, zipSample, "mixed-archive.zip", {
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
      const rejected = await admin.json(detail, "PATCH", {
        expected: { body: [], supplements: [b, local, a] },
        body: [next],
        supplements,
      });
      expect(rejected.status).toBe(400);
      expect(await read()).toEqual(before);
    }
    const ordered = [a, next, local, atLimit, b];
    expect(
      (
        await admin.json(detail, "PATCH", {
          expected: { supplements: [b, local, a] },
          supplements: ordered,
        })
      ).status,
    ).toBe(200);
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

  it("restricts candidates before pagination by field, file Data Scope and target record Permission", async ({
    admin,
    participant,
  }) => {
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

  it("reuses one standalone original across Departments and records, attributing each change to the editor", async ({
    admin,
    participant,
    harness,
  }) => {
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
    const original = "%PDF-1.7\none private original\n%%EOF";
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
    expect(
      (await session.json(first, "PATCH", { expected: { body: [id] }, body: [] })).status,
    ).toBe(200);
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

  it("protects a partially visible field without blocking independent changes or deleting the original", async ({
    admin,
    participant,
  }) => {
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
    expect(
      (
        await admin.json(detail, "PATCH", {
          expected: { supplements: [local] },
          supplements: [local, hidden],
        })
      ).status,
    ).toBe(200);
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
    const replace = await session.json(detail, "PATCH", {
      expected: { body: [], supplements: [local] },
      body: [body],
      supplements: [local],
    });
    expect(replace.status).toBe(403);
    expect(await open()).toEqual(restricted);
    expect(
      (await session.json(detail, "PATCH", { expected: { body: [] }, body: [body] })).status,
    ).toBe(200);
    expect(await (await admin.request(detail)).json()).toMatchObject({
      body: [{ id: body }],
      supplements: [{ id: local }, { id: hidden }],
    });
    const role = `/api/roles/${roleId}`;
    expect((await admin.json(role, "PATCH", { dataScope: "ALL" })).status).toBe(200);
    expect((await session.request(download)).status).toBe(200);
    expect(
      (
        await session.json(detail, "PATCH", {
          expected: { supplements: [local, hidden] },
          supplements: [hidden, local],
        })
      ).status,
    ).toBe(200);
    expect(await open()).toMatchObject({ supplements: [{ id: hidden }, { id: local }] });
    expect((await admin.json(role, "PATCH", { dataScope: "SELF" })).status).toBe(200);
    expect((await session.json(detail, "DELETE")).status).toBe(200);
    expect((await session.request(detail)).status).toBe(404);
    expect(await (await admin.request(`/api/files/${hidden}`)).json()).toMatchObject({
      associationStatus: "unlinked",
      expiresAt: null,
    });
  });

  it("rechecks new file eligibility on save and rolls the entire change back after revocation", async ({
    admin,
    participant,
    harness,
  }) => {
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
    const patch = (id: number) =>
      session.json(detail, "PATCH", {
        expected: { body: [original], supplements: [local] },
        body: [id],
        supplements: [],
      });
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
      expect(
        (await session.json(detail, "PATCH", { expected: { body: [original] }, body: [original] }))
          .status,
      ).toBe(200);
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
    const unavailable = await admin.json(detail, "PATCH", {
      expected: { body: [original], supplements: [local] },
      body: [replacement],
      supplements: [],
    });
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
