import { PERMISSIONS } from "@workspace/shared";
import { describe, expect, vi } from "vitest";

import { withTimeout } from "../../../src/lib/async-utils";
import type { FileDownloadUrlResponseDto } from "../../../src/modules/storage";
import { attachmentTest, records } from "../../support/attachments";
import { uploadAttachment as upload } from "../../support/file-upload";
import { type ApiTestHarness, type TestSession, waitForCondition } from "../../support/harness";

const recordNo = "HT-MANUAL";
const record = `${records}/${recordNo}`;
const name = "manual.txt";
const candidates = `${records}/body/candidates?keyword=${name}&recordNo=${recordNo}`;
const list = `/api/files?bizType=standalone&keyword=${name}`;
const editorPermissions = [
  PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
  PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
  PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
  PERMISSIONS.SYSTEM_FILE_LIST,
  PERMISSIONS.SYSTEM_FILE_UPLOAD,
  PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
];

describe("Standalone files shared across Departments", () => {
  const it = attachmentTest.extend("edit", async ({ harness, admin, participant }) => {
    const deptId = harness.seeded!.rootDepartment.id;
    const department = await admin.json("/api/departments", "POST", {
      parentId: deptId,
      name: "Publishing",
      code: "publishing",
      sortOrder: 1,
    });
    expect(department.status).toBe(201);
    const { id: ownerDeptId } = (await department.json()) as { id: number };
    const { session: owner } = await participant(
      "publisher",
      [
        PERMISSIONS.SYSTEM_FILE_LIST,
        PERMISSIONS.SYSTEM_FILE_UPLOAD,
        PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
        PERMISSIONS.SYSTEM_FILE_DELETE,
        PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      ],
      "SELF",
      ownerDeptId,
    );
    const { session: editor, roleId } = await participant(
      "editor",
      editorPermissions,
      "CUSTOM",
      deptId,
      [deptId, ownerDeptId],
    );
    const id = await upload(owner, "shared original", name, { bizType: "standalone" });
    const file = `/api/files/${id}`;
    const local = await upload(editor, "business upload", "local.txt");
    expect((await editor.json(records, "POST", { recordNo, supplements: [local] })).status).toBe(
      201,
    );
    expect(await (await editor.request(candidates)).json()).toMatchObject({
      total: 1,
      items: [{ id }],
    });
    expect(await (await owner.request(file)).json()).toMatchObject({ canDelete: true });
    const save = () =>
      editor.json(record, "PATCH", {
        expected: { body: [], supplements: [local] },
        body: [id],
        supplements: [],
      });
    const remove = () => owner.json(file, "DELETE");
    const download = `${record}/body/${id}/download-url`;
    return { owner, editor, roleId, id, file, local, save, remove, download };
  });

  async function blockedBy(harness: ApiTestHarness, pid: number) {
    const { rows } = await harness.pool.query<{ pid: number }>(
      "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))",
      [pid],
    );
    return rows[0]?.pid;
  }

  async function downloadUrl(session: TestSession, path: string) {
    const response = await session.request(path);
    expect(response.status).toBe(200);
    return ((await response.json()) as FileDownloadUrlResponseDto).downloadUrl;
  }

  async function whileSigning(
    harness: ApiTestHarness,
    session: TestSession,
    path: string,
    run: () => Promise<void>,
  ) {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const sign = harness.objectStorage.createPresignedDownloadUrl;
    const signer = vi
      .spyOn(harness.objectStorage, "createPresignedDownloadUrl")
      .mockImplementationOnce(async (request) => {
        started.resolve();
        await resume.promise;
        return sign(request);
      });
    const response = session.request(path);
    try {
      await withTimeout(5000, () => started.promise);
      await withTimeout(5000, run);
    } finally {
      resume.resolve();
      signer.mockRestore();
    }
    const signed = await response;
    expect(signed.status).toBe(200);
    return ((await signed.json()) as FileDownloadUrlResponseDto).downloadUrl;
  }

  async function overlapRequests(
    harness: ApiTestHarness,
    table: "sys_attachments" | "sys_files",
    first: () => Promise<Response>,
    second: () => Promise<Response>,
  ) {
    const gate = await harness.pool.connect();
    let earlier: Promise<Response>;
    let later: Promise<Response>;
    try {
      await gate.query("BEGIN");
      // SHARE allows reads and row locks. Pause the first write while it owns
      // the file so that the second request competes for the same original.
      await gate.query(`LOCK TABLE ${table} IN SHARE MODE`);
      const {
        rows: [blocker],
      } = await gate.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      earlier = first();
      let writer: number | undefined;
      await waitForCondition(async () => {
        writer = await blockedBy(harness, blocker!.pid);
        return writer !== undefined;
      });
      // A competing operation may reject immediately or wait for the winner.
      let finished = false;
      later = second().then((response) => {
        finished = true;
        return response;
      });
      await waitForCondition(
        async () => finished || (await blockedBy(harness, writer!)) !== undefined,
      );
    } finally {
      await gate.query("ROLLBACK");
      gate.release();
    }
    return Promise.all([earlier, later]);
  }

  it("rejects a concurrent deletion when the only reference is hidden from the uploader", async ({
    edit,
    harness,
    storage,
  }) => {
    const { owner, editor, id, file, local, save, remove, download } = edit;
    const localUrl = await downloadUrl(editor, `${record}/supplements/${local}/download-url`);
    const [saved, rejected] = await overlapRequests(harness, "sys_attachments", save, remove);
    expect(saved.status).toBe(200);
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ messageKey: "errors.fileInUse" });
    const hidden = await (await owner.request(file)).json();
    expect(hidden).toMatchObject({
      associationStatus: "linked",
      canDelete: false,
      references: [],
      referenceCount: 0,
    });
    expect(JSON.stringify(hidden)).not.toContain(recordNo);
    const search = `/api/files?bizType=standalone&keyword=${recordNo}`;
    expect(await (await owner.request(search)).json()).toMatchObject({ total: 0, items: [] });
    expect(await (await editor.request(search)).json()).toMatchObject({
      total: 1,
      items: [{ id, reference: { recordNo } }],
    });
    expect((await owner.request(download)).status).toBe(404);
    expect(
      await storage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) }),
    ).toMatchObject({ deletedObjectCount: 1, failedFileCount: 0 });
    expect((await fetch(localUrl)).status).toBe(404);
    expect(await (await editor.request(record)).json()).toMatchObject({
      body: [{ id }],
      supplements: [],
    });
    expect(await (await fetch(await downloadUrl(editor, download))).text()).toBe("shared original");
  });

  it("keeps the entire record when deletion wins and rejects a stale selection before cleanup", async ({
    edit,
    harness,
    storage,
  }) => {
    const { owner, editor, file, local, save, remove, download } = edit;
    const originalUrl = await downloadUrl(owner, `${file}/download-url`);
    const before = await (await editor.request(record)).json();
    expect(before).toMatchObject({ body: [], supplements: [{ id: local }] });
    const [deleted, rejected] = await overlapRequests(harness, "sys_files", remove, save);
    expect(deleted.status).toBe(202);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ messageKey: "errors.attachmentUnavailable" });
    expect(await (await editor.request(record)).json()).toEqual(before);
    expect(await (await editor.request(candidates)).json()).toMatchObject({ total: 0, items: [] });
    expect((await save()).status).toBe(400);
    expect((await editor.request(`${file}/download-url`)).status).toBe(404);
    expect((await editor.request(download)).status).toBe(404);
    expect(
      await storage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) }),
    ).toMatchObject({ deletedObjectCount: 1, failedFileCount: 0 });
    expect((await fetch(originalUrl)).status).toBe(404);
    expect(await (await editor.request(record)).json()).toEqual(before);
    const localUrl = await downloadUrl(editor, `${record}/supplements/${local}/download-url`);
    expect(await (await fetch(localUrl)).text()).toBe("business upload");
  });

  it("refuses a download that overlaps a winning deletion, leaving an earlier URL valid", async ({
    edit,
    harness,
  }) => {
    const { editor, file, remove } = edit;
    const path = `${file}/download-url`;
    const earlier = await downloadUrl(editor, path);
    const [deleted, download] = await overlapRequests(harness, "sys_files", remove, () =>
      editor.request(path),
    );
    expect(deleted.status).toBe(202);
    expect(download.status).toBe(404);
    expect(await (await fetch(earlier)).text()).toBe("shared original");
  });

  it("waits for signing to finish before accepting deletion of the original", async ({
    edit,
    harness,
  }) => {
    const { editor, file, remove } = edit;
    const path = `${file}/download-url`;
    let deletion: Promise<Response>;
    const url = await whileSigning(harness, editor, path, async () => {
      let accepted = false;
      deletion = remove().then((response) => {
        accepted = true;
        return response;
      });
      // Resume the signer only when the deletion is blocked or already finished.
      await waitForCondition(
        async () =>
          accepted ||
          (
            await harness.pool.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0",
            )
          ).rows.length > 0,
      );
      expect(accepted).toBe(false);
    });
    expect((await deletion!).status).toBe(202);
    expect(await (await fetch(url)).text()).toBe("shared original");
    expect((await editor.request(path)).status).toBe(404);
  });

  it("allows another download and a business save while a standalone URL is being signed", async ({
    edit,
    harness,
  }) => {
    const { editor, owner, file, save, download } = edit;
    const path = `${file}/download-url`;
    const url = await whileSigning(harness, editor, path, async () => {
      expect((await owner.request(path)).status).toBe(200);
      expect((await save()).status).toBe(200);
    });
    expect(await (await fetch(url)).text()).toBe("shared original");
    expect((await editor.request(download)).status).toBe(200);
  });

  it("permits reuse without uploads and limits a list-only User to metadata in the same Session", async ({
    edit,
    admin,
    storage,
  }) => {
    const { owner, editor, roleId, id, local, file, download } = edit;
    const role = `/api/roles/${roleId}`;
    const withoutUpload = editorPermissions.filter(
      (code) => code !== PERMISSIONS.SYSTEM_FILE_UPLOAD,
    );
    expect((await admin.json(role, "PATCH", { permissionCodes: withoutUpload })).status).toBe(200);
    const presign = await editor.json("/api/files/presign-upload", "POST", {
      fileName: "new.txt",
      mimeType: "text/plain",
      sizeBytes: 3,
    });
    expect(presign.status).toBe(403);
    expect((await editor.json(file, "DELETE")).status).toBe(403);
    expect(await (await editor.request(candidates)).json()).toMatchObject({
      total: 1,
      items: [{ id }],
    });
    expect(
      (await editor.json(record, "PATCH", { expected: { body: [] }, body: [id] })).status,
    ).toBe(200);
    expect(await (await fetch(await downloadUrl(editor, download))).text()).toBe("shared original");
    const localUrl = await downloadUrl(editor, `${record}/supplements/${local}/download-url`);
    const listOnly = withoutUpload.filter((code) => code !== PERMISSIONS.SYSTEM_FILE_DOWNLOAD);
    expect((await admin.json(role, "PATCH", { permissionCodes: listOnly })).status).toBe(200);
    const metadata = { id, canDownload: false, canDelete: false, associationStatus: "linked" };
    expect(await (await editor.request(list)).json()).toMatchObject({
      total: 1,
      items: [metadata],
    });
    expect(await (await editor.request(file)).json()).toMatchObject({
      ...metadata,
      referenceCount: 1,
      references: [{ recordNo }],
    });
    for (const path of [candidates, `${file}/download-url`, download]) {
      expect((await editor.request(path)).status).toBe(403);
    }
    expect(await (await editor.request(record)).json()).toMatchObject({
      body: [{ id }],
      supplements: [{ id: local }],
    });
    // Maintaining an existing reference needs only record access. Removing
    // both last references in one save must retire only the local upload.
    const detach = await editor.json(record, "PATCH", {
      expected: { body: [id], supplements: [local] },
      body: [],
      supplements: [],
    });
    expect(detach.status).toBe(200);
    expect(
      await storage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) }),
    ).toMatchObject({ deletedObjectCount: 1, failedFileCount: 0 });
    expect((await fetch(localUrl)).status).toBe(404);
    expect(await (await owner.request(file)).json()).toMatchObject({
      associationStatus: "unlinked",
      canDelete: true,
      expiresAt: null,
    });
    const originalUrl = await downloadUrl(owner, `${file}/download-url`);
    expect(await (await fetch(originalUrl)).text()).toBe("shared original");
  });

  it("protects the editor's own records when a narrower Data Scope hides a selected original", async ({
    edit,
    admin,
  }) => {
    const { editor, roleId, id, local, file, save } = edit;
    const own = await upload(editor, "other original", name, { bizType: "standalone" });
    const linkedNo = "HT-OTHER";
    const linked = `${records}/${linkedNo}`;
    const businessDownload = `${linked}/body/${id}/download-url`;
    const created = await editor.json(records, "POST", {
      recordNo: linkedNo,
      body: [id],
      supplements: [],
    });
    expect(created.status).toBe(201);
    const before = await (await editor.request(record)).json();
    expect(before).toMatchObject({ body: [], supplements: [{ id: local }] });
    for (const path of [list, candidates]) {
      expect(await (await editor.request(`${path}&page=2&pageSize=1`)).json()).toMatchObject({
        total: 2,
        items: [{ id }],
      });
    }
    expect(await (await fetch(await downloadUrl(editor, businessDownload))).text()).toBe(
      "shared original",
    );
    const change = await admin.json(`/api/roles/${roleId}`, "PATCH", { dataScope: "DEPT" });
    expect(change.status).toBe(200);
    for (const path of [list, candidates]) {
      expect(await (await editor.request(`${path}&pageSize=1`)).json()).toMatchObject({
        total: 1,
        items: [{ id: own }],
      });
    }
    expect(await (await editor.request(`/api/files?keyword=${linkedNo}`)).json()).toMatchObject({
      total: 0,
      items: [],
    });
    expect((await editor.request(file)).status).toBe(404);
    expect((await editor.request(`${file}/download-url`)).status).toBe(403);
    expect((await editor.request(businessDownload)).status).toBe(403);
    expect((await save()).status).toBe(403);
    expect(await (await editor.request(record)).json()).toEqual(before);
    expect(await (await editor.request(linked)).json()).toMatchObject({
      body: [],
      restrictedFields: ["body"],
    });
    expect((await editor.json(linked, "PATCH", { expected: { body: [] }, body: [] })).status).toBe(
      403,
    );
    expect(await (await admin.request(linked)).json()).toMatchObject({ body: [{ id }] });
  });
});
