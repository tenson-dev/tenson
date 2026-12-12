import { schema } from "@workspace/db";
import { DATA_SCOPES, type ImportConflictPolicy, XLSX_MIME_TYPE } from "@workspace/shared";
import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../../src/app-routes";
import { createImportRoutes } from "../../../src/modules/imports/route";
import { commitDuringImport } from "../../support/concurrent-import";
import { createProjectHarness } from "../../support/excel-projects/harness";
import { createProjectImportDefinition } from "../../support/excel-projects/import";
import { projects } from "../../support/excel-projects/model";

type Host = Awaited<ReturnType<typeof createProjectHarness>>;

async function submit(
  host: Host,
  rows: (string | number | boolean)[][],
  policy?: ImportConflictPolicy,
  user = host.editor,
) {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Projects").addRows(rows);
  const body = new FormData();
  body.append(
    "file",
    new Blob([await workbook.xlsx.writeBuffer()], { type: XLSX_MIME_TYPE }),
    "projects.xlsx",
  );
  if (policy) body.append("conflictPolicy", policy);
  return host.request(user, "/api/projects/import", { method: "POST", body });
}

async function resetProjects(host: Host) {
  await host.db.delete(projects);
  const [initial] = await host.db
    .insert(projects)
    .values({
      code: "P001",
      name: "研发平台",
      remark: "内部项目",
      deptId: host.deptId,
      createdBy: host.editor.id,
      version: 9007199254740992n,
      reference: "R001",
    })
    .returning();
  return initial!;
}

async function expectFailure(response: Response, status: number, messageKey?: string) {
  expect(response.status, await response.clone().text()).toBe(status);
  const payload = await response.json();
  if (status === 422)
    expect(payload).toMatchObject({ code: "IMPORT_VALIDATION_FAILED", importedCount: 0 });
  if (status === 400) expect(payload).toMatchObject({ code: "VALIDATION_ERROR", messageKey });
  if (status === 409)
    expect(payload).toMatchObject({ code: "CONFLICT", messageKey: "errors.importConflict" });
  if (status === 403) expect(payload).toMatchObject({ code: "FORBIDDEN" });
  return payload;
}

async function expectSuccess(
  response: Response,
  created: number,
  updated: number,
  skipped: number,
) {
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({
    totalRows: created + updated + skipped,
    importedCount: created + updated,
    createdCount: created,
    updatedCount: updated,
    skippedCount: skipped,
  });
}

const invalidName = "x".repeat(101);
const policies = ["error", "skip", "update"] as const;
const columns = ["code", "name"];
const p001 = eq(projects.code, "P001");
const mixed = [columns, ["P001", "研发平台二期"], ["P002", "客户系统"]];

describe("Project Excel import", () => {
  let host: Host;
  let initial: typeof projects.$inferSelect;
  let otherDept: number;
  const read = () => host.db.select().from(projects).orderBy(projects.code);

  beforeAll(async () => {
    host = await createProjectHarness();
    const admin = await host.signIn("admin", "Admin123!");
    const response = await admin.json("/api/departments", "POST", {
      parentId: host.deptId,
      name: "其他部门",
      sortOrder: 1,
    });
    expect(response.status).toBe(201);
    otherDept = ((await response.json()) as { id: number }).id;
  });
  beforeEach(async () => {
    initial = await resetProjects(host);
  });
  afterAll(async () => host?.dispose());

  it("serves a localized template only to importers and only on a host that opted in", async () => {
    const path = "/api/projects/import/template";
    expect(createOpenApiDocument().paths?.[path]).toBeUndefined();
    expect((await host.request(host.reader, path)).status).toBe(403);
    for (const [locale, code, name, remark, update] of [
      ["zh-CN", "项目编码", "项目名称", "备注", "更新已有记录"],
      ["en-US", "Project code", "Project name", "Remarks", "Update existing records"],
      ["ja-JP", "プロジェクトコード", "プロジェクト名", "備考", "既存データを更新"],
    ] as const) {
      const response = await host.request(host.editor, path, {
        headers: { "Accept-Language": locale },
      });
      expect(response.status).toBe(200);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await response.arrayBuffer());
      expect(workbook.worksheets).toHaveLength(2);
      expect(workbook.worksheets[0]!.getRow(1).values).toMatchObject({
        1: code,
        2: name,
        3: remark,
      });
      expect(JSON.stringify(workbook.worksheets[1]!.getSheetValues())).toContain(update);
    }
  });
  it("requires the import Permission for every strategy and an additional update Permission even for inserts", async () => {
    const file = [columns, ["P002", "新项目"]];
    await expectFailure(await submit(host, file, "error", host.reader), 403);
    await expectFailure(await submit(host, file, "update", host.importer), 403);
    expect(await read()).toEqual([initial]);
    const template = await host.request(host.importer, "/api/projects/import/template");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await template.arrayBuffer());
    const notes = JSON.stringify(workbook.worksheets[1]!.getSheetValues());
    expect(notes).toContain("跳过已有记录");
    expect(notes).not.toContain("更新已有记录");
    await expectSuccess(await submit(host, file, undefined, host.importer), 1, 0, 0);
    await expectSuccess(await submit(host, mixed, "skip", host.importer), 0, 0, 2);
    expect(await read()).toEqual([
      initial,
      expect.objectContaining({
        code: "P002",
        name: "新项目",
        deptId: host.deptId,
        createdBy: host.importer.id,
      }),
    ]);
  });

  it.each(policies)(
    "distinguishes a missing header from a missing cell and rejects duplicate codes in %s",
    async (policy) => {
      await expectFailure(
        await submit(host, [["name"], ["测试"]], policy),
        400,
        "errors.excelHeadersMissing",
      );
      const failure = await expectFailure(
        await submit(host, [columns, [], [" ", "测试"]], policy),
        422,
      );
      expect(failure).toMatchObject({ errors: [{ rowNumber: 3, field: "code" }] });
      const duplicate = await expectFailure(
        await submit(host, [columns, ["P002", "A"], [" P002 ", "B"]], policy),
        422,
      );
      expect(duplicate).toMatchObject({ errors: [{ rowNumber: 3, field: "code" }] });
      expect(await read()).toEqual([initial]);
    },
  );

  it.each(policies)(
    "does not disclose or recreate an existing out-of-scope project in %s",
    async (policy) => {
      const [hidden] = await host.db
        .update(projects)
        .set({ deptId: otherDept })
        .where(p001)
        .returning();
      const failure = await expectFailure(await submit(host, mixed, policy), 422);
      expect(failure).toMatchObject({ errors: [{ field: "code", rowNumber: 2 }] });
      expect(JSON.stringify(failure)).not.toContain(initial.remark);
      expect(await read()).toEqual([hidden]);
    },
  );

  it("defaults to requiring all creation headers and rejects existing projects atomically", async () => {
    await expectFailure(
      await submit(host, [
        ["code", "remark"],
        ["P001", "新备注"],
      ]),
      400,
      "errors.excelHeadersMissing",
    );
    const failure = await expectFailure(await submit(host, mixed), 422);
    expect(failure).toMatchObject({ errors: [{ field: "code", rowNumber: 2 }] });
    expect(await read()).toEqual([initial]);
  });

  it.each(["skip", "update"] as const)(
    "requires name per new row and permits code and remarks alone on existing rows in %s",
    async (policy) => {
      const rows = [
        ["项目编码", "備考"],
        ["  P001  ", "新备注"],
      ];
      const failure = await expectFailure(
        await submit(host, [...rows, [], ["P002", "备注"]], policy),
        422,
      );
      expect(failure).toMatchObject({ errors: [{ field: "name", rowNumber: 4 }] });
      expect(await read()).toEqual([initial]);
      const response = await submit(host, rows, policy);
      if (policy === "skip") {
        await expectSuccess(response, 0, 0, 1);
        expect(await read()).toEqual([initial]);
      } else {
        await expectSuccess(response, 0, 1, 0);
        expect(await read()).toMatchObject([
          { code: "P001", name: "研发平台", remark: "新备注", version: 9007199254740993n },
        ]);
      }
    },
  );

  it("skips validation of ordinary fields only for explicitly skipped existing projects", async () => {
    await expectFailure(
      await submit(host, [columns, ["P001", "ok"], ["P002", invalidName]], "skip"),
      422,
    );
    await expectFailure(
      await submit(host, [columns, ["P001", invalidName], ["P002", "ok"]], "update"),
      422,
    );
    expect(await read()).toEqual([initial]);
    await expectSuccess(
      await submit(host, [columns, ["P001", invalidName], ["P002", "ok"]], "skip"),
      1,
      0,
      1,
    );
    expect(await read()).toEqual([initial, expect.objectContaining({ code: "P002", name: "ok" })]);
  });

  it("preserves the original remark and timestamp on an unchanged row alongside a creation", async () => {
    await expectSuccess(
      await submit(
        host,
        [
          ["code", "name", "remark"],
          ["P001", "研发平台", " "],
          ["P002", "新项目"],
        ],
        "update",
      ),
      1,
      0,
      1,
    );
    expect(await read()).toEqual([
      initial,
      expect.objectContaining({ code: "P002", name: "新项目" }),
    ]);
  });

  it("updates only the supplied name while inserting another row", async () => {
    await expectSuccess(await submit(host, mixed, "update"), 1, 1, 0);
    expect(await read()).toMatchObject([
      { code: "P001", name: "研发平台二期", remark: "内部项目", version: 9007199254740993n },
      { code: "P002", name: "客户系统", remark: null },
    ]);
  });

  it("counts existing projects toward the 5,000 data-row limit before skipping", async () => {
    const file = [
      columns,
      ["P001", "旧项目"],
      ...Array.from({ length: 4999 }, (_, i) => ["N" + i, "新项目"]),
    ];
    await expectFailure(
      await submit(host, [...file, ["P002", "新项目"]], "skip"),
      400,
      "errors.excelRowsExceeded",
    );
    expect(await read()).toEqual([initial]);
    await expectSuccess(await submit(host, file, "skip"), 4999, 0, 1);
    expect(await host.db.$count(projects)).toBe(5000);
    expect(await host.db.select().from(projects).where(p001)).toEqual([initial]);
  });

  it("rolls back an earlier insert batch when another transaction takes the last code", async () => {
    const file = [
      columns,
      ...Array.from({ length: 200 }, (_, i) => ["N" + i, "第一批"]),
      ["P002", "导入"],
    ];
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
      () => submit(host, file, "update"),
    );
    await expectFailure(response, 409);
    expect(await read()).toEqual([
      initial,
      expect.objectContaining({ code: "P002", name: "其他事务" }),
    ]);
  });

  it.each(["name", "remark"] as const)(
    "rejects a stale update when another transaction changes %s",
    async (field) => {
      const response = await commitDuringImport(
        host,
        async (tx) => {
          await tx
            .update(projects)
            .set({ [field]: "他人提交" })
            .where(p001);
        },
        () => submit(host, mixed, "update"),
      );
      await expectFailure(response, 409);
      expect(await read()).toMatchObject([
        { code: "P001", [field]: "他人提交", version: 9007199254740993n },
      ]);
    },
  );

  it.each(["skip", "update"] as const)(
    "rechecks that the %s target is still authorized, live and uniquely identified",
    async (policy) => {
      for (const change of ["delete", "softDelete", "remap", "move"]) {
        const previous = await resetProjects(host);
        const response = await commitDuringImport(
          host,
          async (tx) => {
            if (change === "delete") {
              await tx.delete(projects).where(p001);
            } else if (change === "softDelete") {
              await tx.update(projects).set({ deleted: true }).where(p001);
            } else if (change === "move") {
              await tx.update(projects).set({ deptId: otherDept }).where(p001);
            } else {
              await tx.update(projects).set({ code: "MOVED" }).where(p001);
              await tx.insert(projects).values({
                code: "P001",
                name: "替代项目",
                createdBy: host.importer.id,
                deptId: host.deptId,
              });
            }
          },
          () => submit(host, mixed, policy),
        );
        await expectFailure(response, 409);
        const records = await read();
        if (change === "delete") expect(records).toEqual([]);
        if (change === "softDelete")
          expect(records).toMatchObject([{ id: previous.id, deleted: true }]);
        if (change === "move")
          expect(records).toMatchObject([{ id: previous.id, deptId: otherDept }]);
        if (change === "remap")
          expect(records).toMatchObject([
            { id: previous.id, code: "MOVED" },
            { code: "P001", name: "替代项目" },
          ]);
      }
    },
  );

  it("rechecks the current Data Scope when a Role changes before an all-skipped commit", async () => {
    const role = eq(schema.sysRoles.id, host.editor.roleId);
    const [existing] = await host.db
      .update(projects)
      .set({ createdBy: host.importer.id })
      .where(p001)
      .returning();
    try {
      const response = await commitDuringImport(
        host,
        async (tx) => {
          await tx.update(schema.sysRoles).set({ dataScope: DATA_SCOPES.SELF }).where(role);
        },
        () => submit(host, [["code"], ["P001"]], "skip"),
      );
      await expectFailure(response, 409);
      expect(await read()).toEqual([existing]);
    } finally {
      await host.db.update(schema.sysRoles).set({ dataScope: DATA_SCOPES.DEPT }).where(role);
    }
  });

  it("rechecks an all-skipped batch and rejects a concurrently disabled Department", async () => {
    const response = await commitDuringImport(
      host,
      async (tx) => {
        await tx
          .update(schema.sysDepartments)
          .set({ status: "disabled" })
          .where(eq(schema.sysDepartments.id, host.deptId));
      },
      () => submit(host, [["code"], ["P001"]], "skip"),
    );
    try {
      await expectFailure(response, 409);
      expect(await read()).toEqual([initial]);
    } finally {
      await host.db
        .update(schema.sysDepartments)
        .set({ status: "active" })
        .where(eq(schema.sysDepartments.id, host.deptId));
    }
  });

  it("does not turn an unchanged row into a write after another transaction changes its submitted name", async () => {
    const response = await commitDuringImport(
      host,
      async (tx) => {
        await tx.update(projects).set({ name: "他人提交" }).where(p001);
      },
      () => submit(host, [columns, ["P001", "研发平台"], ["P002", "新项目"]], "update"),
    );
    await expectFailure(response, 409);
    expect(await read()).toMatchObject([{ code: "P001", name: "他人提交" }]);
  });

  it.each(["skip", "update"] as const)(
    "preserves unrelated concurrent changes when %s leaves the row untouched",
    async (policy) => {
      let changed: typeof projects.$inferSelect | undefined;
      const response = await commitDuringImport(
        host,
        async (tx) => {
          [changed] = await tx.update(projects).set({ remark: "他人提交" }).where(p001).returning();
        },
        () =>
          submit(
            host,
            [columns, ["P001", policy === "skip" ? "不同名称" : "研发平台"], ["P002", "新项目"]],
            policy,
          ),
      );
      await expectSuccess(response, 1, 0, 1);
      expect(await read()).toEqual([
        changed,
        expect.objectContaining({ code: "P002", name: "新项目" }),
      ]);
    },
  );
});

describe("Additional import fields", () => {
  let host: Host;
  let initial: typeof projects.$inferSelect;
  const read = () => host.db.select().from(projects).orderBy(projects.code);

  beforeAll(async () => {
    host = await createProjectHarness({
      imports: [createImportRoutes(createProjectImportDefinition(true))],
    });
  });
  beforeEach(async () => {
    initial = await resetProjects(host);
  });
  afterAll(async () => host?.dispose());

  it("updates 0 and false but ignores invalid create-only values until they are submitted on an insert", async () => {
    const headers = ["code", "name", "priority", "enabled", "source"];
    const update = ["P001", "", 0, "否", "illegal"];
    const failure = await expectFailure(
      await submit(host, [headers, update, ["P002", "新项目", 0, "否", "illegal"]], "update"),
      422,
    );
    expect(failure).toMatchObject({ errors: [{ rowNumber: 3, field: "source" }] });
    expect(await read()).toEqual([initial]);
    await expectSuccess(
      await submit(host, [headers, update, ["P002", "新项目", 0, false, "external"]], "update"),
      1,
      1,
      0,
    );
    expect(await read()).toMatchObject([
      { code: "P001", name: "研发平台", priority: 0, enabled: false, source: "internal" },
      { code: "P002", name: "新项目", priority: 0, enabled: false, source: "external" },
    ]);
    await expectSuccess(
      await submit(
        host,
        [
          ["code", "source"],
          ["P001", "external"],
        ],
        "update",
      ),
      0,
      0,
      1,
    );
    expect((await read())[0]).toMatchObject({
      code: "P001",
      source: "internal",
      version: 9007199254740993n,
    });
  });

  it.each(policies)(
    "checks secondary uniqueness before %s even for non-editable fields",
    async (policy) => {
      await host.db.insert(projects).values({
        code: "P003",
        name: "第三个项目",
        reference: "R003",
        createdBy: host.editor.id,
        deptId: host.deptId,
      });
      const before = await read();
      const headers = ["code", "name", "reference"];
      for (const cells of [
        ["P001", "新名称", "R003"],
        ["P002", "新项目", "R001"],
      ]) {
        const failure = await expectFailure(await submit(host, [headers, cells], policy), 422);
        expect(failure).toMatchObject({ errors: [{ field: "reference", rowNumber: 2 }] });
        expect(await read()).toEqual(before);
      }
      const repeated = await expectFailure(
        await submit(
          host,
          [headers, ["P002", "新项目", "R002"], ["P004", "另一项目", " R002 "]],
          policy,
        ),
        422,
      );
      expect(repeated).toMatchObject({ errors: [{ field: "reference", rowNumber: 3 }] });
      expect(await read()).toEqual(before);
    },
  );
});
