import { schema } from "@tenson/db";
import { type ImportValidationFailure, XLSX_MIME_TYPE } from "@tenson/shared";
import { and, eq, inArray } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { projectJob } from "../../../../../tests/support/project-exports";
import { storageExtensions } from "../../../src/lib/runtime/storage";
import type { ExportJobItemDto, ExportJobListResponseDto } from "../../../src/modules/exports";
import type { SettingsReader } from "../../../src/modules/settings/reader";
import {
  createS3ObjectStorageClient,
  createFileStorageService,
} from "../../../src/modules/storage";
import { commitDuringImport } from "../../support/concurrent-import";
import {
  createProjectHarness,
  submitProjectImport,
  startProjectWorker,
} from "../../support/excel-projects/harness";
import { projects } from "../../support/excel-projects/model";
import { sizedWorkbookUpload } from "../../support/excel-upload";
import { uploadAttachment } from "../../support/file-upload";
import { waitForCondition } from "../../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";

const upload = "/api/projects/import";
const download = "/api/projects/export";
const mib = 1024 * 1024;
let rustfs: RustFsTestContainer;
beforeAll(async () => {
  rustfs = await startRustFsTestContainer();
});
afterAll(async () => rustfs?.stop());

async function workbook(response: Response) {
  expect(response.status).toBe(200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await response.arrayBuffer());
  const sheet = book.worksheets[0]!;
  const rows: string[][] = [];
  sheet.eachRow((row) => {
    rows.push(Array.from({ length: sheet.columnCount }, (_, col) => row.getCell(col + 1).text));
  });
  return { name: sheet.name, rows };
}

function postJson(body: unknown, locale = "en-US") {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Accept-Language": locale,
      "X-Timezone": "Asia/Tokyo",
    },
    body: JSON.stringify(body),
  };
}

describe.each(["import", "export", "both"] as const)("Project Excel routes (%s)", (mode) => {
  let host: Awaited<ReturnType<typeof createProjectHarness>>;

  beforeAll(async () => {
    host = await createProjectHarness({
      mode,
      syncExportMaxRows: 2,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
    });
  });
  afterAll(async () => host?.dispose());

  async function downloadLink(path: string) {
    const response = await host.request(host.editor, path);
    expect(response.status).toBe(200);
    const { downloadUrl } = (await response.json()) as { downloadUrl: string };
    return fetch(downloadUrl);
  }

  async function expectManagedFile(fileId: number, bizType: string) {
    const { db, editor, request } = host;
    const [file] = await db.select().from(schema.sysFiles).where(eq(schema.sysFiles.id, fileId));
    expect(file).toMatchObject({ bizType, status: "ready", createdBy: editor.id });
    expect((await request(editor, `/api/files/${fileId}`)).status).toBe(404);
    expect((await request(editor, `/api/files/${fileId}/download-url`)).status).toBe(404);
    const list = await request(editor, "/api/files");
    expect(await list.json()).toMatchObject({ total: 0, items: [] });
    const bind = await request(
      editor,
      "/api/attachment-examples",
      postJson({ recordNo: "EXCEL-" + fileId, supplements: [fileId] }),
    );
    expect(bind.status).toBe(400);
    expect(await bind.json()).toMatchObject({ messageKey: "errors.attachmentUnavailable" });
    expect(await db.$count(schema.sysAttachments, eq(schema.sysAttachments.fileId, fileId))).toBe(
      0,
    );
  }

  it("mounts only the opted-in operations, including their permissions and import limit", async () => {
    const { reader, request } = host;
    const doc = (await (await request(reader, "/doc")).json()) as {
      paths: Record<string, unknown>;
      components: { schemas: { ExportJobItem: { properties: { bizType: { enum: string[] } } } } };
    };
    expect(
      Object.keys(doc.paths)
        .filter((path) => path.startsWith("/api/projects/"))
        .sort(),
    ).toEqual([
      ...(mode === "import" ? [] : [download]),
      ...(mode === "export"
        ? []
        : [
            upload,
            upload + "/error-reports/{fileId}/download-url",
            upload + "/jobs",
            upload + "/jobs/{jobId}",
            upload + "/template",
          ]),
    ]);
    expect(doc.components.schemas.ExportJobItem.properties.bizType.enum).toEqual(
      mode === "import"
        ? ["users", "audit_logs", "login_logs"]
        : ["users", "audit_logs", "login_logs", "projects"],
    );
    const expectedImport = mode === "export" ? 404 : 403;
    expect((await request(reader, upload + "/template")).status).toBe(expectedImport);
    expect((await request(reader, upload + "/jobs")).status).toBe(expectedImport);
    expect((await request(reader, upload + "/error-reports/1/download-url")).status).toBe(
      expectedImport,
    );
    expect((await request(reader, upload, { method: "POST" })).status).toBe(expectedImport);
    expect((await request(reader, download, { method: "POST" })).status).toBe(
      mode === "import" ? 404 : 403,
    );
    for (const [method, path] of [
      ["PATCH", upload],
      ["POST", upload + "/extra"],
      ["POST", download],
      ["POST", upload],
    ] as const) {
      // A chunked upload exercises the streaming limit even without Content-Length.
      const init = {
        method,
        body: new Blob([new Uint8Array(2 * mib + 1)]).stream(),
        duplex: "half" as const,
      };
      const response = await request(reader, path, init);
      if (path === upload && method === "POST" && mode !== "export") {
        expect(response.status).toBe(403);
      } else {
        expect(response.status).toBe(413);
        expect(await response.json()).toMatchObject({ messageKey: "errors.bodyTooLarge" });
      }
    }
  });

  if (mode !== "export") {
    it("accepts the 10 MiB file in an 11 MiB body and rejects one extra byte at either boundary", async () => {
      const book = new ExcelJS.Workbook();
      book.addWorksheet("Projects").addRows([
        ["code", "name"],
        ["B001", "边界"],
      ]);
      const sized = sizedWorkbookUpload(new Uint8Array(await book.xlsx.writeBuffer()), {
        mode: "sync",
      });
      for (const [bytes, messageKey] of [
        [11 * mib + 1, "errors.importBodyTooLarge"],
        [11 * mib, "validation.xlsxSizeLimit"],
      ] as const) {
        const init = sized(10 * mib + 1, bytes);
        const chunked = { ...init, body: new Blob([init.body]).stream(), duplex: "half" as const };
        const response = await host.request(host.editor, upload, chunked);
        expect(response.status).toBe(413);
        expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR", messageKey });
      }
      const valid = await host.request(host.editor, upload, sized(10 * mib, 11 * mib));
      expect(valid.status).toBe(200);
      expect(await valid.json()).toMatchObject({ createdCount: 1, importedCount: 1 });
      expect(await host.db.select().from(projects)).toMatchObject([{ code: "B001", name: "边界" }]);
    });

    it("requires update Permission and rolls back earlier inserts when a concurrent writer takes the last code", async () => {
      await host.db.delete(projects);
      const rows = [
        ["code", "name"],
        ...Array.from({ length: 200 }, (_, i) => ["N" + i, "第一批"]),
        ["P002", "导入"],
      ];
      expect((await submitProjectImport(host, rows, "update", host.importer)).status).toBe(403);
      expect(await host.db.$count(projects)).toBe(0);
      const response = await commitDuringImport(
        host,
        async (tx) => {
          await tx.insert(projects).values({
            code: "P002",
            name: "其他事务",
            createdBy: host.importer.id,
            deptId: host.deptId,
          });
        },
        () => submitProjectImport(host, rows, "update"),
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "CONFLICT",
        messageKey: "errors.importConflict",
      });
      expect(await host.db.select().from(projects)).toMatchObject([
        { code: "P002", name: "其他事务", createdBy: host.importer.id },
      ]);
    });

    it("checks report ownership and source on both import routes, independently of file permissions", async () => {
      const { editor, importer, request } = host;
      const project = await submitProjectImport(host, [
        ["code", "name"],
        ["BAD", ""],
      ]);
      const book = new ExcelJS.Workbook();
      book.addWorksheet("Users").addRows([
        ["username", "name", "email", "password", "dept"],
        ["project_editor", "User", "editor@example.com", "Password123!", String(host.deptId)],
      ]);
      const form = new FormData();
      form.append(
        "file",
        new File([new Uint8Array(await book.xlsx.writeBuffer())], "users.xlsx", {
          type: XLSX_MIME_TYPE,
        }),
      );
      const user = await request(editor, "/api/users/import", { method: "POST", body: form });
      for (const [response, module, other] of [
        [project, "projects", "users"],
        [user, "users", "projects"],
      ] as const) {
        expect(response.status).toBe(422);
        const failure = (await response.json()) as ImportValidationFailure;
        const id = failure.errorReportFileId!;
        expect(id).toBeGreaterThan(0);
        const report = (source: string) => `/api/${source}/import/error-reports/${id}/download-url`;
        expect((await request(editor, report(other))).status).toBe(404);
        expect((await request(importer, report(module))).status).toBe(403);
        const result = await workbook(await downloadLink(report(module)));
        expect(result.rows[1]!.slice(0, 2)).toEqual([
          "2",
          module === "projects" ? "BAD" : "project_editor",
        ]);
        await expectManagedFile(id, "import_error_report");
      }
    });
  }

  if (mode !== "import") {
    it("applies filters, Data Scope, selected IDs and page column order to synchronous workbooks", async () => {
      const { editor, db, deptId, request } = host;
      await db.delete(projects);
      const admin = await host.signIn("admin", "Admin123!");
      const other = await admin.json("/api/departments", "POST", {
        parentId: deptId,
        name: "其他部门",
        sortOrder: 1,
      });
      expect(other.status).toBe(201);
      const { id: hiddenDept } = (await other.json()) as { id: number };
      const owner = { createdBy: editor.id, deptId };
      const [first, second, third, excluded, hidden] = await db
        .insert(projects)
        .values([
          { ...owner, code: "P003", name: "Alpha", remark: "3" },
          { ...owner, code: "P001", name: "Zen", remark: "1" },
          { ...owner, code: "P002", name: "Zen", remark: "2" },
          { ...owner, code: "X001", name: "Excluded" },
          { ...owner, code: "P004", name: "Zen", deptId: hiddenDept },
          { ...owner, code: "P005", name: "Zen", deleted: true },
        ])
        .returning();
      const filtered = await request(
        editor,
        download,
        postJson({
          filters: { keyword: "Zen", sortBy: "name", sortOrder: "desc" },
          rows: { kind: "filtered" },
          columns: { kind: "standard" },
        }),
      );
      expect(await workbook(filtered)).toEqual({
        name: "Project list",
        rows: [
          ["Project code", "Project name", "Remarks"],
          ["P001", "Zen", "1"],
          ["P002", "Zen", "2"],
        ],
      });
      const selected = (ids: number[]) =>
        request(
          editor,
          download,
          postJson({
            filters: { keyword: "P", sortBy: "name", sortOrder: "desc" },
            rows: { kind: "selected", ids },
            columns: { kind: "visible", ids: ["remark", "project", "name"] },
          }),
        );
      expect((await workbook(await selected([first!.id, second!.id]))).rows).toEqual([
        ["Remarks", "Project code", "Project name"],
        ["1", "P001", "Zen"],
        ["3", "P003", "Alpha"],
      ]);
      for (const invalid of [excluded!, hidden!]) {
        const response = await selected([third!.id, invalid.id]);
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          messageKey: "errors.exportSelectionChanged",
        });
      }
      expect(await db.$count(schema.sysExportJobs)).toBe(0);
    });

    it("publishes the persisted selection through a separately assembled Worker, listing and downloading each localized file", async () => {
      const { editor, db, deptId, request } = host;
      await db.delete(projects);
      const values = Array.from({ length: 201 }, (_, index) => ({
        code: "P" + (index + 1),
        name: "Same",
        remark: String(index),
        createdBy: editor.id,
        deptId,
      }));
      const inserted = await db
        .insert(projects)
        .values([...values, { ...values[0]!, code: "P202" }])
        .returning();
      const body = {
        filters: { keyword: "P", sortBy: "name", sortOrder: "desc" },
        rows: {
          kind: "selected",
          ids: inserted
            .slice(0, 201)
            .map(({ id }) => id)
            .reverse(),
        },
        columns: { kind: "visible", ids: ["remark", "project", "name"] },
      };
      const expected = new Map<number, { name: string; headers: string[] }>();
      for (const [locale, name, headers] of [
        ["zh-CN", "项目列表", ["备注", "项目编码", "项目名称"]],
        ["en-US", "Project list", ["Remarks", "Project code", "Project name"]],
        ["ja-JP", "プロジェクト一覧", ["備考", "プロジェクトコード", "プロジェクト名"]],
      ] as const) {
        const accepted = await request(editor, download, postJson(body, locale));
        expect(accepted.status).toBe(202);
        const { job } = (await accepted.json()) as { job: ExportJobItemDto };
        expect(job).toMatchObject({
          bizType: "projects",
          status: "pending",
          fileId: null,
          totalRows: 201,
        });
        const [persisted] = await db
          .select()
          .from(schema.sysExportJobs)
          .where(eq(schema.sysExportJobs.id, job.id));
        expect(persisted).toMatchObject({
          queryParams: body,
          createdBy: editor.id,
          preferences: { locale, timezone: "Asia/Tokyo" },
        });
        expected.set(job.id, { name, headers: [...headers] });
      }
      const close = await startProjectWorker(host, mode, rustfs.config);
      try {
        await waitForCondition(
          async () =>
            (await db.$count(
              schema.sysExportJobs,
              and(
                eq(schema.sysExportJobs.createdBy, editor.id),
                inArray(schema.sysExportJobs.status, ["completed", "failed"]),
              ),
            )) === 3,
          20_000,
        );
      } finally {
        await close();
      }
      const listing = await request(editor, "/api/exports");
      expect(listing.status).toBe(200);
      const result = (await listing.json()) as ExportJobListResponseDto;
      expect(result).toMatchObject({ total: 3, activeCount: 0, syncExportMaxRows: 2 });
      expect(result.items.map(({ id }) => id)).toEqual([...expected.keys()].reverse());
      const other = await request(host.reader, "/api/exports");
      expect(await other.json()).toMatchObject({ total: 0, items: [] });
      for (const job of result.items) {
        expect(job).toMatchObject(projectJob);
        const { name, headers } = expected.get(job.id)!;
        expect(job.fileName.startsWith(name + "_")).toBe(true);
        const path = `/api/exports/${job.id}/download-url`;
        expect((await request(host.reader, path)).status).toBe(403);
        expect(await workbook(await downloadLink(path))).toEqual({
          name,
          rows: [headers, ...values.map(({ code, name, remark }) => [remark, code, name])],
        });
        await expectManagedFile(job.fileId!, "export_artifact");
      }
    });
  }

  if (mode === "both") {
    it("preserves record authorization and cleanup of real attachments on the same host", async () => {
      const { editor, reader, request, db } = host;
      const id = await uploadAttachment(editor.session, "ordinary attachment");
      const recordNo = "ATT-1";
      const create = await request(
        editor,
        "/api/attachment-examples",
        postJson({ recordNo, supplements: [id] }),
      );
      expect(create.status).toBe(201);
      const [file] = await db.select().from(schema.sysFiles).where(eq(schema.sysFiles.id, id));
      const files = createFileStorageService({
        extensions: storageExtensions,
        db,
        storage: rustfs.storage,
        settings: {
          resolve: async () => ({ source: "default", value: 0 }),
        } as unknown as SettingsReader,
      });
      const sweep = () => files.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) });
      await sweep();
      const record = "/api/attachment-examples/" + recordNo;
      const generic = `/api/files/${id}/download-url`;
      for (const path of [generic, `${record}/supplements/${id}/download-url`]) {
        expect(await (await downloadLink(path)).text()).toBe("ordinary attachment");
        expect((await request(reader, path)).status).toBe(403);
      }
      expect((await request(editor, record, { method: "DELETE" })).status).toBe(200);
      expect((await request(editor, generic)).status).toBe(404);
      expect(await sweep()).toMatchObject({ updatedFileCount: 1 });
      expect(await rustfs.storage.headObject(file!.objectKey)).toEqual({ exists: false });
    });
  }
});
