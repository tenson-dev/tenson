import { schema } from "@workspace/db";
import {
  DATA_SCOPES,
  DICT_CODES,
  type ImportValidationFailure,
  PERMISSIONS,
} from "@workspace/shared";
import { passwordMinLengthSetting } from "@workspace/shared/settings";
import { and, desc, eq, inArray } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { logger } from "../../../src/lib/observability";
import { extractExcelCellText, XLSX_MIME_TYPE } from "../../../src/modules/excel";
import { prepareUserInsert } from "../../../src/modules/sessions/credentials";
import { commitDuringImport } from "../../support/concurrent-import";
import { sizedWorkbookUpload } from "../../support/excel-upload";
import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";

async function createXlsxBuffer(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("用户导入数据");
  ws.addRow([...headers]);
  for (const row of rows) {
    ws.addRow([...row]);
  }
  const raw = await wb.xlsx.writeBuffer();
  return Buffer.from(raw);
}

async function parseXlsxBuffer(buffer: Buffer): Promise<{
  sheetNames: string[];
  firstSheetRows: string[][];
  secondSheetText: string;
  examples: string[];
}> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheetNames = wb.worksheets.map((ws) => ws.name);
  const firstSheetRows: string[][] = [];
  const firstSheet = wb.worksheets[0];
  firstSheet?.eachRow((row) => {
    const cells: string[] = [];
    for (let col = 1; col <= firstSheet.columnCount; col += 1) {
      cells.push(extractExcelCellText(row.getCell(col).value));
    }
    firstSheetRows.push(cells);
  });

  const secondSheetChunks: string[] = [];
  const secondSheet = wb.worksheets[1];
  secondSheet?.eachRow((row) => {
    row.eachCell((cell) => {
      const text = extractExcelCellText(cell.value);
      if (text.length > 0) {
        secondSheetChunks.push(text);
      }
    });
  });

  return {
    sheetNames,
    firstSheetRows,
    examples: (firstSheetRows[0] ?? []).map((_, index) =>
      extractExcelCellText(secondSheet?.getRow(index + 2).getCell(5).value),
    ),
    secondSheetText: secondSheetChunks.join("\n"),
  };
}

function buildMultipartUpload(fileName: string, buffer: Buffer): FormData {
  const formData = new FormData();
  const blob = new Blob([new Uint8Array(buffer)], { type: XLSX_MIME_TYPE });
  formData.append("file", blob, fileName);
  return formData;
}

const IMPORT_HEADERS = [
  "用户名",
  "姓名",
  "邮箱",
  "手机号",
  "初始密码",
  "所属部门",
  "角色编码",
  "状态",
] as const;

describe("Spec 08-04 — User Excel import template, atomic Zod/RBAC validation, error report, and transactional persistence", () => {
  let rustfs: RustFsTestContainer;
  let harness: ApiTestHarness;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
    await rustfs?.stop();
  });

  it("requires an explicit country calling code in Excel and looks up only complete international numbers", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    async function submit(phone: string) {
      const data = await createXlsxBuffer(IMPORT_HEADERS, [
        [
          "intl_user",
          "号码测试",
          "intl_user@example.test",
          phone,
          "IntlPass123!",
          String(harness.seeded!.rootDepartment.id),
        ],
      ]);
      return admin.request("/api/users/import", {
        method: "POST",
        body: buildMultipartUpload("phones.xlsx", data),
      });
    }
    for (const invalid of ["13800138000", "+99913800138000", "+86"]) {
      const rejected = await submit(invalid);
      expect(rejected.status).toBe(422);
      expect(await rejected.json()).toMatchObject({ errors: [{ field: "phone" }] });
    }
    expect((await submit("+8613800138000")).status).toBe(200);
    for (const key of ["phone", "keyword"]) {
      const search = async (value: string) =>
        (await admin.request("/api/users?" + key + "=" + encodeURIComponent(value))).json();
      expect(await search("+86 138 0013 8000")).toMatchObject({
        total: 1,
        items: [{ username: "intl_user" }],
      });
    }
    const localKeyword = await admin.request("/api/users?keyword=13800138000");
    expect(await localKeyword.json()).toMatchObject({ total: 0 });
    const localPhone = await admin.request("/api/users?phone=13800138000");
    expect(localPhone.status).toBe(400);
  });

  it("accepts exactly one multipart workbook, rejecting unsupported conflict policies and repeated file fields", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const workbook = await createXlsxBuffer(IMPORT_HEADERS, []);
    const upload = () => buildMultipartUpload("input.xlsx", workbook);
    const duplicate = upload();
    duplicate.append("file", new File(["extra"], "extra.xlsx"));
    for (const body of [
      duplicate,
      ...["skip", "update", "unexpected"].map((policy) => {
        const form = upload();
        form.append("conflictPolicy", policy);
        return form;
      }),
    ]) {
      const response = await admin.request("/api/users/import", { method: "POST", body });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        messageKey: expect.stringMatching(/^errors\.import/),
      });
    }
  });

  it("limits only registered import POSTs to 11 MiB, then the enclosed file to 10 MiB", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const mib = 1024 * 1024;
    const upload = sizedWorkbookUpload(
      await createXlsxBuffer(IMPORT_HEADERS, [
        [
          "body_limit",
          "Limit",
          "body_limit@example.com",
          "",
          "Valid123!",
          String(harness.seeded!.rootDepartment.id),
        ],
      ]),
      { mode: "sync" },
    );
    const send = (fileSize: number, bodySize: number) =>
      admin.request("/api/users/import", upload(fileSize, bodySize));
    for (const [bytes, messageKey] of [
      [11 * mib + 1, "errors.importBodyTooLarge"],
      [11 * mib, "validation.xlsxSizeLimit"],
    ] as const) {
      const response = await send(10 * mib + 1, bytes);
      expect(response.status, await response.clone().text()).toBe(413);
      expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR", messageKey });
    }
    const valid = await send(10 * mib, 11 * mib);
    expect(valid.status, await valid.clone().text()).toBe(200);
    expect(await valid.json()).toEqual({
      totalRows: 1,
      importedCount: 1,
      createdCount: 1,
      updatedCount: 0,
      skippedCount: 0,
    });
    for (const [method, path] of [
      ["PATCH", "/api/users/import"],
      ["POST", "/api/other/import"],
      ["POST", "/api/users/import/extra"],
    ] as const) {
      const rejected = await admin.request(path, { method, body: new Uint8Array(2 * mib + 1) });
      expect(rejected.status).toBe(413);
      expect(await rejected.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        messageKey: "errors.bodyTooLarge",
      });
    }
  });

  it("enforces Permission, serves two-sheet template, rejects invalid/escalated rows atomically with private error report, and imports valid Users with encrypted phone and login credentials", async () => {
    const adminSession = await harness.signIn("admin", "Admin123!");
    const rootDeptId = harness.seeded!.rootDepartment.id;

    // Create Dept A and Dept B
    const deptARes = await adminSession.json("/api/departments", "POST", {
      parentId: rootDeptId,
      name: "导入研发部",
      sortOrder: 10,
    });
    expect(deptARes.status).toBe(201);
    const deptA = (await deptARes.json()) as { id: number; name: string };

    const deptBRes = await adminSession.json("/api/departments", "POST", {
      parentId: rootDeptId,
      name: "导入财务部",
      sortOrder: 20,
    });
    expect(deptBRes.status).toBe(201);
    const deptB = (await deptBRes.json()) as { id: number; name: string };

    const childRes = await adminSession.json("/api/departments", "POST", {
      parentId: deptA.id,
      name: "导入研发子部",
      sortOrder: 15,
    });
    expect(childRes.status).toBe(201);
    const child = (await childRes.json()) as { id: number; name: string };

    // Create Roles:
    // 1) `dept_importer` can import into Dept A and its descendants.
    const importerRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "dept_importer",
      name: "部门导入员",
      dataScope: DATA_SCOPES.DEPT_AND_CHILD,
      permissionCodes: [
        PERMISSIONS.SYSTEM_USER_LIST,
        PERMISSIONS.SYSTEM_USER_IMPORT,
        PERMISSIONS.SYSTEM_USER_VIEW_PHONE,
      ],
    });
    expect(importerRoleRes.status).toBe(201);
    const importerRole = (await importerRoleRes.json()) as { id: number };

    // 2) `dept_member`: subset role assignable by `dept_importer`
    const memberRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "dept_member",
      name: "普通成员",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(memberRoleRes.status).toBe(201);
    const memberRole = (await memberRoleRes.json()) as { id: number };

    // 3) `privileged_role`: has SYSTEM_ROLE_DELETE (outside `dept_importer`'s permissions)
    const privRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "privileged_role",
      name: "高权角色",
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_ROLE_DELETE],
    });
    expect(privRoleRes.status).toBe(201);

    // Create Users: importer in Dept A, and another user in Dept A without import permission
    const importerUserRes = await adminSession.json("/api/users", "POST", {
      username: "imp_dept_a_mgr",
      name: "部门导入经理",
      email: "imp_a_mgr@example.com",
      password: "Password123!",
      deptId: deptA.id,
      roleIds: [importerRole.id],
    });
    expect(importerUserRes.status).toBe(201);
    const importerUser = (await importerUserRes.json()) as { id: string };

    const observerUserRes = await adminSession.json("/api/users", "POST", {
      username: "imp_observer",
      name: "无导入权限员",
      email: "imp_observer@example.com",
      password: "Password123!",
      deptId: deptA.id,
      roleIds: [memberRole.id],
    });
    expect(observerUserRes.status).toBe(201);

    const peerImporterRes = await adminSession.json("/api/users", "POST", {
      username: "imp_peer_mgr",
      name: "同部门另一导入员",
      email: "imp_peer@example.com",
      password: "Password123!",
      deptId: deptA.id,
      roleIds: [importerRole.id],
    });
    expect(peerImporterRes.status).toBe(201);

    const importerSession = await harness.signIn("imp_dept_a_mgr", "Password123!");
    const observerSession = await harness.signIn("imp_observer", "Password123!");
    const peerImporterSession = await harness.signIn("imp_peer_mgr", "Password123!");

    // 1. User without `system:user:import` gets 403 on template & import
    expect((await observerSession.request("/api/users/import/template")).status).toBe(403);
    const dummyBuf = await createXlsxBuffer(IMPORT_HEADERS, [
      ["u_unauth", "测试", "u_unauth@example.com", "", "Password123!", deptA.name, "", "正常"],
    ]);
    expect(
      (
        await observerSession.request("/api/users/import", {
          method: "POST",
          body: buildMultipartUpload("unauth.xlsx", dummyBuf),
        })
      ).status,
    ).toBe(403);

    // 2. Download standard template and verify 2 sheets + Dictionary labels + scoped Dept hints
    const tplRes = await importerSession.request("/api/users/import/template");
    expect(tplRes.status).toBe(200);
    expect(tplRes.headers.get("content-type")).toBe(XLSX_MIME_TYPE);
    expect(tplRes.headers.get("content-disposition")).toContain("filename*=UTF-8''");
    const tplParsed = await parseXlsxBuffer(Buffer.from(await tplRes.arrayBuffer()));
    expect(tplParsed.sheetNames).toEqual(["用户导入数据", "填写说明"]);
    expect(tplParsed.firstSheetRows[0]).toEqual([...IMPORT_HEADERS]);
    expect(tplParsed.firstSheetRows).toHaveLength(1);
    expect(tplParsed.secondSheetText).toContain("active / 正常 / Active / 有効");
    expect(tplParsed.secondSheetText).toContain("disabled / 停用 / Disabled / 無効");
    expect(tplParsed.secondSheetText).toContain(deptA.name);
    expect(tplParsed.secondSheetText).toContain(child.name);
    expect(tplParsed.secondSheetText).not.toContain(deptB.name);
    expect(tplParsed.secondSheetText).toContain("dept_member");
    expect(tplParsed.secondSheetText).not.toContain("privileged_role");
    expect(tplParsed.secondSheetText).not.toContain("super_admin");
    expect(tplParsed.secondSheetText).toContain("仅新增");

    // 3. Submit workbook with 1 valid row + 6 distinct failure cases -> 422 atomic zero-write + error report
    const badWorkbook = await createXlsxBuffer(IMPORT_HEADERS, [
      // Row 2: completely valid (must NOT be written due to atomicity!)
      [
        "imp_valid_should_rollback",
        "应回滚用户",
        "imp_valid_rb@example.com",
        "+8613811112222",
        "SecretPass123!",
        deptA.name,
        "dept_member",
        "正常",
      ],
      // Row 3: independent identity, phone, password, Department and Role failures
      [
        "imp_valid_should_rollback",
        "重复用户名",
        "imp_dup@example.com",
        "13800138000x",
        "A9@bad",
        "Missing Department",
        "missing_role",
        "正常",
      ],
      // Row 4: out-of-scope Department (Dept B) + invalid Dictionary label
      [
        "imp_oob_dept",
        "越权部门用户",
        "imp_oob@example.com",
        "+8613900001111",
        "SecretPass123!",
        deptB.name,
        "",
        "已注销",
      ],
      // Row 5: privilege escalation (super_admin + privileged_role)
      [
        "imp_escalate",
        "越权角色用户",
        "imp_esc@example.com",
        "",
        "SecretPass123!",
        deptA.name,
        "super_admin,privileged_role",
        "正常",
      ],
      // Row 6: existing DB username + unknown Department
      [
        "admin",
        "冲突账号",
        "imp_conflict@example.com",
        "",
        "SecretPass123!",
        "根本不存在的部门",
        "",
        "正常",
      ],
    ]);

    const badRes = await importerSession.request("/api/users/import", {
      method: "POST",
      body: buildMultipartUpload("bad-users.xlsx", badWorkbook),
    });
    expect(badRes.status, await badRes.clone().text()).toBe(422);
    const badBody = (await badRes.json()) as {
      code: string;
      totalRows: number;
      failedRowCount: number;
      importedCount: number;
      errors: Array<{ rowNumber: number; field: string; message: string; value: string }>;
      errorReportFileId: number | null;
      errorReportFileName: string | null;
    };

    expect(badBody.code).toBe("IMPORT_VALIDATION_FAILED");
    expect(badBody.totalRows).toBe(5);
    expect(badBody.failedRowCount).toBe(4);
    expect(badBody.importedCount).toBe(0);
    expect(badBody.errorReportFileId).not.toBeNull();
    expect(JSON.stringify(badBody)).not.toContain("SecretPass123!");

    // Check exact row numbers & reasons reported
    const independent = badBody.errors.filter(({ rowNumber }) => rowNumber === 3);
    expect(independent.map(({ field }) => field).toSorted()).toEqual([
      "dept",
      "password",
      "phone",
      "roleCodes",
      "username",
    ]);
    expect(JSON.stringify(badBody)).not.toMatch(/13800138000|A9@bad/);
    expect(badBody.errors.some((e) => e.rowNumber === 4 && e.field === "dept")).toBe(true);
    expect(badBody.errors.some((e) => e.rowNumber === 4 && e.field === "status")).toBe(true);
    expect(badBody.errors.some((e) => e.rowNumber === 5 && e.field === "roleCodes")).toBe(true);
    expect(badBody.errors.some((e) => e.rowNumber === 6 && e.field === "username")).toBe(true);
    expect(badBody.errors.some((e) => e.rowNumber === 6 && e.field === "dept")).toBe(true);

    // Zero dirty writes: even Row 2 (`imp_valid_should_rollback`) must NOT exist in DB!
    const rollbackCheck = await harness.db
      .select({ id: schema.sysUsers.id })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.username, "imp_valid_should_rollback"));
    expect(rollbackCheck).toHaveLength(0);

    // Another importer in the SAME dept cannot download someone else's error report (strict owner-only!)
    const peerErrDownload = await peerImporterSession.request(
      `/api/users/import/error-reports/${badBody.errorReportFileId}/download-url`,
    );
    expect(peerErrDownload.status).toBe(403);

    // Initiator CAN download the error report `.xlsx` from RustFS and inspect failed rows + masked password
    const ownerErrDownload = await importerSession.request(
      `/api/users/import/error-reports/${badBody.errorReportFileId}/download-url`,
    );
    expect(ownerErrDownload.status).toBe(200);
    const errDownloadData = (await ownerErrDownload.json()) as { downloadUrl: string };
    const reportResp = await fetch(errDownloadData.downloadUrl);
    expect(reportResp.status).toBe(200);
    const reportParsed = await parseXlsxBuffer(Buffer.from(await reportResp.arrayBuffer()));
    expect(reportParsed.firstSheetRows[0]?.[0]).toBe("原行号");
    expect(reportParsed.firstSheetRows[0]?.at(-1)).toBe("错误原因");
    // Header + 4 failed rows
    expect(reportParsed.firstSheetRows).toHaveLength(5);
    const reportSerialized = JSON.stringify(reportParsed.firstSheetRows);
    expect(reportSerialized).not.toMatch(/SecretPass123!|13800138000|A9@bad/);
    const reasons = reportParsed.firstSheetRows.find(([number]) => number === "3")?.at(-1);
    for (const { message } of independent) expect(reasons).toContain(message);
    expect(reportSerialized).toContain("******");
    expect(reportSerialized).toContain("超出您的数据范围");

    const originalBindings = await harness.db.$count(schema.sysUserRoles);
    for (const [column, value, field] of [
      [0, " BATCH_0 ", "username"],
      [2, " BATCH_0@EXAMPLE.COM ", "email"],
      [4, "short", "password"],
      [5, deptB.name, "dept"],
      [6, "privileged_role", "roleCodes"],
    ] as const) {
      const rows = Array.from({ length: 100 }, (_, index) => [
        "batch_" + index,
        "Batch",
        "batch_" + index + "@example.com",
        "",
        "Password123!",
        deptA.name,
        "dept_member",
        "",
      ]);
      rows[99]![column] = value;
      const response = await importerSession.request("/api/users/import", {
        method: "POST",
        body: buildMultipartUpload("batch.xlsx", await createXlsxBuffer(IMPORT_HEADERS, rows)),
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "IMPORT_VALIDATION_FAILED",
        totalRows: 100,
        failedRowCount: 1,
        importedCount: 0,
        errors: [{ rowNumber: 101, field }],
      });
      expect(
        await harness.db.$count(
          schema.sysUsers,
          inArray(
            schema.sysUsers.username,
            rows.map((row) => row[0]!),
          ),
        ),
      ).toBe(0);
      expect(await harness.db.$count(schema.sysUserRoles)).toBe(originalBindings);
    }

    // 4. Submit completely valid `.xlsx` with 2 Users (by Dept name & by Dept ID, active & disabled via Chinese labels)
    const goodWorkbook = await createXlsxBuffer(IMPORT_HEADERS, [
      [
        "imp_ok_alice",
        "导入爱丽丝",
        "imp_ok_alice@example.com",
        "+8613866667777",
        "AlicePass123!",
        deptA.name,
        "dept_member",
        "正常",
      ],
      [
        "imp_ok_bob",
        "导入鲍勃",
        "imp_ok_bob@example.com",
        "",
        "BobPass123!",
        String(deptA.id),
        "",
        "停用",
      ],
    ]);

    const goodRes = await importerSession.request("/api/users/import", {
      method: "POST",
      body: buildMultipartUpload("valid-users.xlsx", goodWorkbook),
    });
    expect(goodRes.status).toBe(200);
    const goodBody = (await goodRes.json()) as { totalRows: number; importedCount: number };
    expect(goodBody).toEqual({
      totalRows: 2,
      importedCount: 2,
      createdCount: 2,
      updatedCount: 0,
      skippedCount: 0,
    });

    // Verify encrypted phone & blind index in DB + reveal endpoint returns exact plaintext
    const [aliceDb] = await harness.db
      .select()
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.username, "imp_ok_alice"));
    expect(aliceDb).toBeDefined();
    expect(aliceDb?.phoneEncrypted).toBeTruthy();
    expect(aliceDb?.phoneEncrypted).not.toContain("13866667777");
    expect(aliceDb?.phoneHash).toBeTruthy();
    expect(aliceDb?.banned).toBe(false);
    expect(aliceDb?.deptId).toBe(deptA.id);

    const revealRes = await importerSession.request(`/api/users/${aliceDb!.id}/phone`);
    expect(revealRes.status).toBe(200);
    expect((await revealRes.json()) as { phone: string }).toMatchObject({
      phone: "+8613866667777",
      phoneMasked: "+86138****7777",
    });

    // Verify disabled imported User has `banned === true`
    const [bobDb] = await harness.db
      .select()
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.username, "imp_ok_bob"));
    expect(bobDb?.banned).toBe(true);
    expect(bobDb?.deptId).toBe(deptA.id);

    expect(aliceDb?.passwordHash).toMatch(/^\$argon2id\$/u);
    const snapshot = await harness.authzService.getSnapshot(aliceDb!.id);
    expect(snapshot.permissions).toContain(PERMISSIONS.SYSTEM_USER_LIST);
    expect(
      await harness.db.$count(
        schema.sysUserRoles,
        and(
          eq(schema.sysUserRoles.userId, aliceDb!.id),
          eq(schema.sysUserRoles.roleId, memberRole.id),
        ),
      ),
    ).toBe(1);
    const aliceSession = await harness.signIn("imp_ok_alice", "AlicePass123!");
    const meRes = await aliceSession.request("/api/me");
    expect(meRes.status).toBe(200);

    // Verify Audit Log recorded `system:user:import` cleanly with ZERO plaintext secrets
    const auditLogs = await harness.db
      .select({
        action: schema.sysAuditLogs.action,
        statusCode: schema.sysAuditLogs.statusCode,
        payload: schema.sysAuditLogs.payload,
      })
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.userId, importerUser.id))
      .orderBy(desc(schema.sysAuditLogs.id));

    expect(
      auditLogs.some((log) => log.action === "system:user:import" && log.statusCode === 200),
    ).toBe(true);
    const serializedAudit = JSON.stringify(auditLogs);
    expect(serializedAudit).not.toContain("AlicePass123!");
    expect(serializedAudit).not.toContain("BobPass123!");
    expect(serializedAudit).not.toContain("13866667777");
  });

  it("keeps the first 200 of 204 errors and zero writes whether the full private report uploads, is unconfigured, or fails", async () => {
    const dept = String(harness.seeded!.rootDepartment.id);
    const invalid = Array.from({ length: 68 }, (_, index) => [
      "bad_" + index,
      "=1+2",
      "bad_" + index + "@example.com",
      "13800138000x",
      "A9@bad",
      dept,
      "",
      "invalid-status",
      "private-helper",
    ]);
    const workbook = await createXlsxBuffer(
      [...IMPORT_HEADERS, "辅助列"],
      [
        ["valid_report", "Valid", "valid_report@example.com", "+8613900001111", "Valid123!", dept],
        [],
        ...invalid,
      ],
    );
    const submit = async (app: ApiTestHarness) => {
      const userCount = await app.db.$count(schema.sysUsers);
      const admin = await app.signIn("admin", "Admin123!");
      const body = buildMultipartUpload("private-helper.xlsx", workbook);
      body.append("importModule", "other");
      const response = await admin.request("/api/users/import", { method: "POST", body });
      expect(response.status).toBe(422);
      const failure = (await response.json()) as ImportValidationFailure;
      expect(failure).toMatchObject({
        code: "IMPORT_VALIDATION_FAILED",
        totalRows: 69,
        failedRowCount: 68,
        errorCount: 204,
        importedCount: 0,
        errorsTruncated: true,
      });
      expect(failure.errors).toHaveLength(200);
      expect(failure.errors.map((error) => error.rowNumber)).toEqual(
        Array.from({ length: 200 }, (_, index) => 4 + Math.floor(index / 3)),
      );
      expect(failure.errors.slice(0, 3)).toMatchObject([
        { field: "phone", value: "******" },
        { field: "password", value: "******" },
        { field: "status", value: "invalid-status" },
      ]);
      expect(JSON.stringify(failure)).not.toMatch(
        /13800138000|A9@bad|private-helper|13900001111|Valid123!/,
      );
      expect(await app.db.$count(schema.sysUsers)).toBe(userCount);
      return failure;
    };
    const success = await submit(harness);
    const id = success.errorReportFileId!;
    const admin = await harness.signIn("admin", "Admin123!");
    const link = await admin.request(`/api/users/import/error-reports/${id}/download-url`);
    expect(link.status).toBe(200);
    const { downloadUrl } = (await link.json()) as { downloadUrl: string };
    const file = await fetch(downloadUrl);
    expect(file.status).toBe(200);
    const { firstSheetRows } = await parseXlsxBuffer(Buffer.from(await file.arrayBuffer()));
    expect(firstSheetRows[0]).toEqual(["原行号", ...IMPORT_HEADERS, "错误原因"]);
    expect(firstSheetRows).toHaveLength(69);
    const reasons = success.errors
      .slice(0, 3)
      .map(({ fieldLabel, message }) => `[${fieldLabel}] ${message}`);
    for (const [index, row] of firstSheetRows.slice(1).entries()) {
      expect(row[0]).toBe(String(4 + index));
      expect(row[2]).toBe("'=1+2");
      expect(row.slice(4, 6)).toEqual(["******", "******"]);
      expect(row.at(-1)?.split("；")).toEqual(reasons);
    }
    expect(JSON.stringify(firstSheetRows)).not.toMatch(/13800138000|A9@bad|private-helper/);
    const noReport = { ...success, errorReportFileId: null, errorReportFileName: null };
    const unconfigured = await createApiTestHarness({ seed: true });
    try {
      expect(await submit(unconfigured)).toEqual(noReport);
    } finally {
      await unconfigured.dispose();
    }
    const warning = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const upload = vi
      .spyOn(rustfs.storage, "uploadStream")
      .mockRejectedValueOnce(
        new Error(
          "private-helper 13800138000x A9@bad https://storage.example.test/?X-Amz-Signature=x",
        ),
      );
    try {
      expect(await submit(harness)).toEqual({ ...noReport, errorReportUploadFailed: true });
      expect(warning).toHaveBeenCalledWith(
        expect.objectContaining({ module: "users" }),
        expect.any(String),
      );
      expect(JSON.stringify(warning.mock.calls)).not.toMatch(
        /private-helper|13800138000|A9@bad|https?:|X-Amz-/,
      );
    } finally {
      upload.mockRestore();
      warning.mockRestore();
    }
  });

  it("writes localized templates and error reports and accepts mixed-Locale headers and Dictionary labels", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    for (const [locale, dataSheet, guide, firstHeader, fileName, statusLabel] of [
      ["en-US", "User import data", "Instructions", "Username", "User import template", "Active"],
      [
        "ja-JP",
        "ユーザーインポート",
        "入力ガイド",
        "ユーザー名",
        "ユーザーインポート用テンプレート",
        "有効",
      ],
    ] as const) {
      const response = await admin.request("/api/users/import/template", {
        headers: { "Accept-Language": locale },
      });
      expect(response.status).toBe(200);
      expect(decodeURIComponent(response.headers.get("content-disposition") ?? "")).toContain(
        fileName,
      );
      const workbook = await parseXlsxBuffer(Buffer.from(await response.arrayBuffer()));
      expect(workbook.sheetNames).toEqual([dataSheet, guide]);
      expect(workbook.firstSheetRows[0]?.[0]).toBe(firstHeader);
      expect(workbook.secondSheetText).toContain(statusLabel);
      expect(workbook.examples[3]).toBe("+8613800138000");
      expect(workbook.examples.at(-1)).toBe("active");
    }

    const dept = String(harness.seeded!.rootDepartment.id);
    const headers = [
      "Username (Required)",
      "氏名（必須）",
      "email",
      "Initial password*",
      "所属部门（必填）",
      "Status",
    ];
    const workbook = await createXlsxBuffer(headers, [
      [
        "mixed_locale_en",
        "Mixed language",
        "mixed_locale_en@example.com",
        "Import321!",
        dept,
        "Active",
      ],
      [
        "mixed_locale_ja",
        "混合ロケール",
        "mixed_locale_ja@example.com",
        "Import321!",
        dept,
        "無効",
      ],
    ]);
    const valid = await admin.request("/api/users/import", {
      method: "POST",
      headers: { "Accept-Language": "ja-JP" },
      body: buildMultipartUpload("mixed.xlsx", workbook),
    });
    expect(valid.status, await valid.clone().text()).toBe(200);
    expect(await valid.json()).toMatchObject({ importedCount: 2 });
    const [user] = await harness.db
      .select({ banned: schema.sysUsers.banned })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.username, "mixed_locale_ja"));
    expect(user?.banned).toBe(true);

    const invalidWorkbook = await createXlsxBuffer(headers, [
      [
        "mixed_locale_invalid",
        "Invalid status",
        "mixed_bad@example.com",
        "Import321!",
        dept,
        "invalid",
      ],
    ]);
    const boundary = "i18n-import-validation-fixture";
    const retryBody = new Uint8Array(
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="invalid.xlsx"\r\nContent-Type: ${XLSX_MIME_TYPE}\r\n\r\n`,
        ),
        invalidWorkbook,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    );
    const retryHeaders = {
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      "Idempotency-Key": "localized-import-validation-fixture",
    };
    const invalid = await admin.request("/api/users/import", {
      method: "POST",
      headers: { ...retryHeaders, "Accept-Language": "en-US", "X-Timezone": "America/New_York" },
      body: retryBody,
    });
    expect(invalid.status).toBe(422);
    expect(invalid.headers.get("content-language")).toBe("en-US");
    const result = (await invalid.json()) as {
      message: string;
      errorReportFileId: number;
      errorReportFileName: string;
      errors: unknown[];
    };
    expect(result.message).toBe("Parsed 1 row. 1 row has validation errors. No data was imported.");
    const replay = await admin.request("/api/users/import", {
      method: "POST",
      headers: { ...retryHeaders, "Accept-Language": "ja-JP" },
      body: retryBody,
    });
    expect(replay.status).toBe(422);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(replay.headers.get("content-language")).toBe("en-US");
    expect(await replay.json()).toEqual(result);

    const invalidJapanese = await admin.request("/api/users/import", {
      method: "POST",
      headers: { "Accept-Language": "ja-JP" },
      body: buildMultipartUpload("invalid.xlsx", invalidWorkbook),
    });
    expect(invalidJapanese.status).toBe(422);
    expect(invalidJapanese.headers.get("content-language")).toBe("ja-JP");
    expect(await invalidJapanese.json()).toMatchObject({
      message: "1 行を読み込みました。1 行に入力エラーがあるため、データは取り込まれませんでした。",
      totalRows: 1,
      failedRowCount: 1,
      importedCount: 0,
    });
    expect(result.errorReportFileName).toContain("User import error report");
    expect(result.errors).toEqual([
      expect.objectContaining({
        field: "status",
        fieldLabel: "Status",
        message: expect.stringContaining("Invalid user status"),
      }),
    ]);
    const download = await admin.request(
      "/api/users/import/error-reports/" + result.errorReportFileId + "/download-url",
    );
    const { downloadUrl } = (await download.json()) as { downloadUrl: string };
    const file = await fetch(downloadUrl);
    const report = await parseXlsxBuffer(Buffer.from(await file.arrayBuffer()));
    expect(report.sheetNames).toEqual(["Import errors"]);
    expect(report.firstSheetRows[0]?.[0]).toBe("Original row");
    expect(report.firstSheetRows[0]?.at(-1)).toBe("Error details");
    expect(report.firstSheetRows[1]?.at(-1)).toContain("Invalid user status");
    expect(JSON.stringify(report)).not.toContain("Import321!");
  });
  it("rejects an untouched template and imports explicitly entered example values using the status code", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const [activeStatus] = await harness.db
      .select({ id: schema.sysDictData.id, typeId: schema.sysDictTypes.id })
      .from(schema.sysDictTypes)
      .innerJoin(schema.sysDictData, eq(schema.sysDictData.dictTypeId, schema.sysDictTypes.id))
      .where(
        and(
          eq(schema.sysDictTypes.code, DICT_CODES.USER_STATUS),
          eq(schema.sysDictData.value, "active"),
        ),
      );
    expect(activeStatus).toBeDefined();
    const update = await admin.json(
      `/api/dictionaries/${activeStatus!.typeId}/items/${activeStatus!.id}`,
      "PATCH",
      { translations: { "en-US": "disabled" } },
    );
    expect(update.status).toBe(200);

    const headers = { "Accept-Language": "en-US" };
    const response = await admin.request("/api/users/import/template", { headers });
    expect(response.status).toBe(200);
    const template = Buffer.from(await response.arrayBuffer());
    const workbook = await parseXlsxBuffer(template);
    expect(workbook.examples.at(-1)).toBe("active");
    expect(workbook.secondSheetText).toContain("the code takes precedence");
    expect(workbook.secondSheetText).toContain("active / 正常 / disabled / 有効");

    const untouched = await admin.request("/api/users/import", {
      method: "POST",
      headers,
      body: buildMultipartUpload("template.xlsx", template),
    });
    expect(untouched.status).toBe(400);
    expect(await untouched.json()).toMatchObject({ messageKey: "errors.excelNoData" });
    const filled = await createXlsxBuffer(workbook.firstSheetRows[0]!, [workbook.examples]);
    const imported = await admin.request("/api/users/import", {
      method: "POST",
      headers,
      body: buildMultipartUpload("filled.xlsx", filled),
    });
    expect(imported.status, await imported.clone().text()).toBe(200);
    expect(await imported.json()).toMatchObject({ importedCount: 1 });
    const [user] = await harness.db
      .select({ banned: schema.sysUsers.banned })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.username, workbook.examples[0]!));
    expect(user?.banned).toBe(false);
  });
  it("rejects the entire import when the importer's Role narrows its Data Scope after preflight", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const deptId = harness.seeded!.rootDepartment.id;
    const other = await admin.json("/api/departments", "POST", {
      name: "Other import Department",
      parentId: deptId,
    });
    expect(other.status).toBe(201);
    const { id: otherDeptId } = (await other.json()) as { id: number };
    const role = await admin.json("/api/roles", "POST", {
      code: "import_only",
      name: "Import only",
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_IMPORT],
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };
    const importer = await admin.json("/api/users", "POST", {
      username: "import_only",
      name: "Importer",
      email: "import_only@example.com",
      password: "Password123!",
      deptId,
      roleIds: [roleId],
    });
    expect(importer.status).toBe(201);
    const { id: importerId } = (await importer.json()) as { id: string };
    const session = await harness.signIn("import_only", "Password123!");
    const users = ["scope_inside", "scope_outside"];
    const workbook = await createXlsxBuffer(
      IMPORT_HEADERS,
      users.map((name, index) => [
        name,
        name,
        name + "@example.com",
        "+8613800138999",
        "Private123!",
        String(index === 0 ? deptId : otherDeptId),
      ]),
    );
    const response = await commitDuringImport(
      harness,
      async (tx) => {
        // Hold the target until the importer reaches its write transaction.
        await tx
          .select()
          .from(schema.sysDepartments)
          .where(eq(schema.sysDepartments.id, otherDeptId))
          .for("update");
        await tx
          .update(schema.sysRoles)
          .set({ dataScope: DATA_SCOPES.DEPT })
          .where(eq(schema.sysRoles.id, roleId));
      },
      () =>
        session.request("/api/users/import", {
          method: "POST",
          body: buildMultipartUpload("private-users.xlsx", workbook),
        }),
    );
    expect(response.status, await response.clone().text()).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "CONFLICT",
      messageKey: "errors.importConflict",
    });
    expect(await harness.db.$count(schema.sysUsers, inArray(schema.sysUsers.username, users))).toBe(
      0,
    );
    const [audit] = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(
        and(
          eq(schema.sysAuditLogs.userId, importerId),
          eq(schema.sysAuditLogs.action, PERMISSIONS.SYSTEM_USER_IMPORT),
        ),
      );
    expect(audit).toMatchObject({
      statusCode: 409,
      payload: { meta: { module: "users", policy: "error", totalRows: 2 } },
    });
    expect(audit?.payload).not.toHaveProperty("after");
    expect(JSON.stringify(audit?.payload)).not.toMatch(
      /scope_inside|scope_outside|13800138999|Private123!|private-users.xlsx|https?:|X-Amz-/,
    );
  });

  it("checks Department state again when committing a valid Excel batch", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const root = harness.seeded!.rootDepartment;
    const departmentResponse = await admin.json("/api/departments", "POST", {
      parentId: root.id,
      name: "Import commit Department",
    });
    expect(departmentResponse.status).toBe(201);
    const dept = (await departmentResponse.json()) as { id: number };
    const users = ["commit_batch_one", "commit_batch_two"];
    const password = "Password123!CommitCheck";
    const workbook = await createXlsxBuffer(
      IMPORT_HEADERS,
      users.map((username, index) => [
        username,
        username,
        `${username}@example.com`,
        "",
        password,
        String(index === 0 ? root.id : dept.id),
        "",
        "active",
      ]),
    );
    const imported = await commitDuringImport(
      harness,
      async (tx) => {
        await tx
          .update(schema.sysDepartments)
          .set({ status: "disabled" })
          .where(eq(schema.sysDepartments.id, dept.id));
      },
      () =>
        admin.request("/api/users/import", {
          method: "POST",
          body: buildMultipartUpload("commit-validation.xlsx", workbook),
        }),
    );
    expect(imported.status).toBe(400);
    const single = await admin.json("/api/users", "POST", {
      username: users[1],
      name: users[1],
      email: `${users[1]}@example.com`,
      password,
      deptId: dept.id,
      roleIds: [],
    });
    expect(single.status).toBe(400);
    expect(
      await harness.db
        .select()
        .from(schema.sysUsers)
        .where(inArray(schema.sysUsers.username, users)),
    ).toHaveLength(0);
  });

  it("rolls back every User when a competing transaction commits a unique username after preflight", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const deptId = harness.seeded!.rootDepartment.id;
    const usernames = ["before_conflict", "concurrent_identity"];
    const workbook = await createXlsxBuffer(
      IMPORT_HEADERS,
      usernames.map((name) => [
        name,
        name,
        name + "@example.com",
        "",
        "Password123!",
        String(deptId),
      ]),
    );
    const concurrent = await prepareUserInsert({
      id: "concurrent-winner",
      username: "concurrent_identity",
      name: "Concurrent",
      email: "winner@example.com",
      password: "Other123!",
      deptId,
    });
    const response = await commitDuringImport(
      harness,
      async (tx) => {
        await tx.insert(schema.sysUsers).values(concurrent);
      },
      () =>
        admin.request("/api/users/import", {
          method: "POST",
          body: buildMultipartUpload("conflict.xlsx", workbook),
        }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "CONFLICT",
      messageKey: "errors.importConflict",
    });
    expect(
      await harness.db
        .select({ id: schema.sysUsers.id })
        .from(schema.sysUsers)
        .where(inArray(schema.sysUsers.username, usernames)),
    ).toEqual([{ id: "concurrent-winner" }]);
  });

  it("accepts only the declared headers and counts sparse mixed-locale data by original row", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const headers = [
      " ＊ ＥＭＡＩＬ ",
      "氏名（必須）",
      "password*",
      "用户名",
      "所属部门（必填）",
      "other",
      "创建时间",
      "",
    ];
    const helper = ["", "   ", "", "", "", "notes", "tomorrow", "hidden"];
    const invalid = [
      "test-header@example.com",
      "Invalid",
      "short",
      "test_header",
      String(harness.seeded!.rootDepartment.id),
    ];
    for (const [head, rows, key] of [
      [[...headers, "Username"], [invalid], "errors.excelHeadersDuplicate"],
      [headers.slice(1), [invalid], "errors.excelHeadersMissing"],
      [headers, [helper], "errors.excelNoData"],
      [[], [invalid], "errors.excelHeadersMissing"],
    ] as const) {
      const body = buildMultipartUpload("headers.xlsx", await createXlsxBuffer(head, rows));
      const response = await admin.request("/api/users/import", { method: "POST", body });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR", messageKey: key });
    }
    const body = buildMultipartUpload(
      "rows.xlsx",
      await createXlsxBuffer(headers, [helper, [], invalid]),
    );
    body.append("conflictPolicy", "error");
    const response = await admin.request("/api/users/import", { method: "POST", body });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      totalRows: 1,
      failedRowCount: 1,
      errors: [{ rowNumber: 4, field: "password" }],
    });
  });

  it("validates 5000 data rows and rejects the next row before writing any User", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const dept = String(harness.seeded!.rootDepartment.id);
    const rows = Array.from({ length: 5000 }, (_, index) => [
      "row_" + index,
      "Test",
      "row_" + index + "@example.com",
      "",
      index === 4999 ? "short" : "Password123!",
      dept,
    ]);
    const send = async () => {
      const form = buildMultipartUpload(
        "rows.xlsx",
        await createXlsxBuffer(IMPORT_HEADERS, [[], ...rows]),
      );
      form.set("mode", "sync");
      return admin.request("/api/users/import", {
        method: "POST",
        body: form,
      });
    };
    const atLimit = await send();
    expect(atLimit.status).toBe(422);
    expect(await atLimit.json()).toMatchObject({
      totalRows: 5000,
      failedRowCount: 1,
      errors: [{ rowNumber: 5002, field: "password" }],
    });
    rows.push(["another"]);
    const oversized = await send();
    expect(oversized.status).toBe(400);
    expect(await oversized.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      messageKey: "errors.excelRowsExceeded",
    });
  }, 30_000);

  it("uses the saved password minimum in template guidance, examples, and Excel import", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const min = 20;
    const setting = await admin.json("/api/settings/security", "PATCH", {
      [passwordMinLengthSetting.key]: min,
    });
    expect(setting.status).toBe(200);
    const root = harness.seeded!.rootDepartment;
    const shortWorkbook = await createXlsxBuffer(IMPORT_HEADERS, [
      [
        "short_policy_example",
        "Short password",
        "short_policy@example.com",
        "",
        "short1",
        String(root.id),
        "",
        "active",
      ],
    ]);
    const rejected = await admin.request("/api/users/import", {
      method: "POST",
      headers: { "Accept-Language": "zh-CN" },
      body: buildMultipartUpload("short-password.xlsx", shortWorkbook),
    });
    expect(rejected.status).toBe(422);
    expect(await rejected.json()).toMatchObject({
      importedCount: 0,
      errors: [
        expect.objectContaining({
          field: "password",
          value: "******",
          message: "初始密码至少 20 位",
        }),
      ],
    });

    for (const [locale, guidance] of [
      ["zh-CN", "20-128 位字符"],
      ["en-US", "20–128 characters"],
      ["ja-JP", "20～128 文字"],
    ] as const) {
      const template = await admin.request("/api/users/import/template", {
        headers: { "Accept-Language": locale },
      });
      expect(template.status).toBe(200);
      const { firstSheetRows, secondSheetText, examples } = await parseXlsxBuffer(
        Buffer.from(await template.arrayBuffer()),
      );
      expect(secondSheetText).toContain(guidance);
      const [head] = firstSheetRows;
      expect(examples[4]).toHaveLength(min);
      const exportedExample = [...examples];
      exportedExample[0] = `policy_${locale.toLowerCase()}`;
      exportedExample[2] = `${exportedExample[0]}@example.com`;
      const reimport = await createXlsxBuffer(head!, [exportedExample]);
      const accepted = await admin.request("/api/users/import", {
        method: "POST",
        headers: { "Accept-Language": locale },
        body: buildMultipartUpload("policy-template.xlsx", reimport),
      });
      expect(accepted.status, await accepted.clone().text()).toBe(200);
      expect(await accepted.json()).toMatchObject({ importedCount: 1 });
    }
  });
});
