import { schema } from "@workspace/db";
import { DATA_SCOPES, PERMISSIONS } from "@workspace/shared";
import { desc, eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { XLSX_MIME_TYPE } from "../../../src/modules/excel";
import { prepareUserInsert } from "../../../src/modules/sessions/credentials";
import { createUserQueryRepo } from "../../../src/modules/users/query";
import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";

async function parseXlsxResponse(response: Response): Promise<{
  sheetName: string;
  headers: string[];
  rows: string[][];
}> {
  const buffer = Buffer.from(await response.arrayBuffer());
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new Error("Expected at least one worksheet in exported .xlsx");
  }

  const allRows: string[][] = [];
  sheet.eachRow((row) => {
    const values: string[] = [];
    for (let col = 1; col <= sheet.columnCount; col += 1) {
      const val = row.getCell(col).value;
      if (val === null || val === undefined) {
        values.push("");
      } else if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        values.push(String(val));
      } else if (val instanceof Date) {
        values.push(val.toISOString());
      } else {
        values.push(JSON.stringify(val));
      }
    }
    allRows.push(values);
  });

  const [headers = [], ...rows] = allRows;
  return { headers, rows, sheetName: sheet.name };
}

describe("Spec 08-02 — Streaming Excel synchronous User export with Data Scope, Dictionary labels, and phone masking", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  describe("User export ordering and creation times within one millisecond", () => {
    const keyword = "microtime";
    const fixtures = [
      ["Chen", "2026-03-08T05:00:00.123100Z"],
      ["Bai", "2026-03-08T05:00:00.123500Z"],
      ["Bai", "2026-03-08T05:00:00.123500Z"],
      ["An", "2026-03-08T05:00:00.123900Z"],
    ] as const;

    beforeAll(async () => {
      const users = await Promise.all(
        fixtures.map(async ([name, timestamp], index) => {
          const id = keyword + index;
          const user = await prepareUserInsert({
            id,
            username: id,
            name,
            email: id + "@example.test",
            password: "UnusedFixture123!",
            deptId: harness.seeded!.rootDepartment.id,
          });
          // A JS Date would discard the microseconds before the fixture reaches PostgreSQL.
          return { ...user, createdAt: sql`${timestamp}::timestamptz` };
        }),
      );
      await harness.db.insert(schema.sysUsers).values(users);
    });

    it.each([
      ["createdAt", "asc", ["microtime0", "microtime1", "microtime2", "microtime3"]],
      ["createdAt", "desc", ["microtime3", "microtime1", "microtime2", "microtime0"]],
      ["name", "asc", ["microtime3", "microtime1", "microtime2", "microtime0"]],
      ["username", "desc", ["microtime3", "microtime2", "microtime1", "microtime0"]],
    ] as const)(
      "exports each User once in %s %s order across batch boundaries",
      async (sortBy, sortOrder, expected) => {
        const actor = await harness.authzService.getSnapshot(harness.seeded!.superAdminUserId);
        const repo = createUserQueryRepo(harness.db, harness.fieldCryptoKeyRing);
        const batches = repo.iterateExportBatches({ keyword, sortBy, sortOrder }, actor, {
          batchSize: 2,
        });
        let index = 0;
        for await (const batch of batches) {
          for (const user of batch) {
            expect(user.id).toBe(expected[index]);
            index += 1;
          }
        }
        expect(index).toBe(expected.length);
      },
    );

    it("keeps both endpoints of a microsecond filter inclusive in the list, count and workbook", async () => {
      const session = await harness.signIn("admin", "Admin123!");
      const query = new URLSearchParams({
        keyword,
        startAt: "2026-03-08T05:00:00.123500Z",
        endAt: "2026-03-08T05:00:00.123500Z",
      });
      const list = await session.request("/api/users?" + query);
      expect(await list.json()).toMatchObject({
        total: 2,
        items: [{ id: "microtime1" }, { id: "microtime2" }],
      });
      const response = await session.request("/api/users/export?" + query);
      expect(response.headers.get("x-export-total-rows")).toBe("2");
      const workbook = await parseXlsxResponse(response);
      expect(workbook.rows.map((row) => row[0])).toEqual(["microtime1", "microtime2"]);
    });
  });

  it("enforces Permission, Data Scope, filters, Dictionary status translation, masked phone, and Audit Log", async () => {
    const adminSession = await harness.signIn("admin", "Admin123!");

    // Create two isolated departments
    const deptARes = await adminSession.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "华东研发部",
      code: "export_dept_a",
      sortOrder: 10,
    });
    expect(deptARes.status).toBe(201);
    const deptA = (await deptARes.json()) as { id: number };

    const deptBRes = await adminSession.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "华南销售部",
      code: "export_dept_b",
      sortOrder: 20,
    });
    expect(deptBRes.status).toBe(201);
    const deptB = (await deptBRes.json()) as { id: number };

    // Create roles: Dept-scoped exporter, No-export viewer
    const exporterRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "dept_exporter",
      name: "部门导出员",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_EXPORT],
    });
    expect(exporterRoleRes.status).toBe(201);
    const exporterRole = (await exporterRoleRes.json()) as { id: number };

    const noExportRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "viewer_no_export",
      name: "仅查看无导出",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(noExportRoleRes.status).toBe(201);
    const noExportRole = (await noExportRoleRes.json()) as { id: number };

    // Create users across Dept A (2 users: one active with phone, one disabled) and Dept B (1 user)
    const expUserRes = await adminSession.json("/api/users", "POST", {
      username: "exp_dept_a_lead",
      name: "张华东",
      email: "exp_a_lead@example.com",
      phone: "13912345678",
      password: "Password123!",
      deptId: deptA.id,
      roleIds: [exporterRole.id],
    });
    expect(expUserRes.status).toBe(201);
    const expUserA = (await expUserRes.json()) as { id: string };

    const disabledUserRes = await adminSession.json("/api/users", "POST", {
      username: "exp_dept_a_off",
      name: "李停用",
      email: "exp_a_off@example.com",
      phone: "13688889999",
      password: "Password123!",
      deptId: deptA.id,
      roleIds: [noExportRole.id],
    });
    expect(disabledUserRes.status).toBe(201);
    const disabledUserA = (await disabledUserRes.json()) as { id: string };

    const banRes = await adminSession.json(`/api/users/${disabledUserA.id}/status`, "POST", {
      banned: true,
      banReason: "测试停用",
    });
    expect(banRes.status).toBe(200);

    const deptBUserRes = await adminSession.json("/api/users", "POST", {
      username: "exp_dept_b_staff",
      name: "王华南",
      email: "exp_b_staff@example.com",
      phone: "13700001111",
      password: "Password123!",
      deptId: deptB.id,
      roleIds: [noExportRole.id],
    });
    expect(deptBUserRes.status).toBe(201);

    // 1. User without `system:user:export` gets 403
    const noExportSession = await harness.signIn("exp_dept_b_staff", "Password123!");
    const forbiddenRes = await noExportSession.request("/api/users/export");
    expect(forbiddenRes.status).toBe(403);

    // 2. Dept A exporter exports all users in scope -> receives ONLY Dept A users (2 rows), masked phones, Chinese Dictionary labels
    const exporterSession = await harness.signIn("exp_dept_a_lead", "Password123!");
    const exportRes = await exporterSession.request(
      "/api/users/export?sortBy=username&sortOrder=asc",
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("content-type")).toBe(XLSX_MIME_TYPE);
    expect(exportRes.headers.get("content-disposition")).toContain("filename*=UTF-8''");
    expect(exportRes.headers.get("x-export-total-rows")).toBe("2");

    const parsed = await parseXlsxResponse(exportRes);
    expect(parsed.headers).toEqual([
      "用户名",
      "姓名",
      "邮箱",
      "手机号",
      "所属部门",
      "角色",
      "状态",
      "创建时间",
    ]);
    expect(parsed.rows).toHaveLength(2);

    const [rowLead, rowOff] = parsed.rows;
    expect(rowLead?.[0]).toBe("exp_dept_a_lead");
    expect(rowLead?.[1]).toBe("张华东");
    expect(rowLead?.[3]).toBe("139****5678");
    expect(rowLead?.[4]).toBe("华东研发部");
    expect(rowLead?.[5]).toBe("部门导出员");
    expect(rowLead?.[6]).toBe("正常");

    expect(rowOff?.[0]).toBe("exp_dept_a_off");
    expect(rowOff?.[3]).toBe("136****9999");
    expect(rowOff?.[6]).toBe("停用");

    // Plaintext phone numbers must never appear anywhere in exported rows
    const serialized = JSON.stringify(parsed.rows);
    expect(serialized).not.toContain("13912345678");
    expect(serialized).not.toContain("13688889999");
    expect(serialized).not.toContain("exp_dept_b_staff");

    // 3. Filter parameter (`status=disabled`) restricts exported rows to matching user only
    const filteredRes = await exporterSession.request("/api/users/export?status=disabled");
    expect(filteredRes.status).toBe(200);
    expect(filteredRes.headers.get("x-export-total-rows")).toBe("1");
    const filteredParsed = await parseXlsxResponse(filteredRes);
    expect(filteredParsed.rows).toHaveLength(1);
    expect(filteredParsed.rows[0]?.[0]).toBe("exp_dept_a_off");
    expect(filteredParsed.rows[0]?.[6]).toBe("停用");

    // The same date predicate drives list, count, and synchronous workbook rows.
    await harness.db
      .update(schema.sysUsers)
      .set({ createdAt: new Date("2026-03-09T03:59:59Z") })
      .where(eq(schema.sysUsers.id, expUserA.id));
    const dateQuery = new URLSearchParams({
      startAt: "2026-03-08T05:00:00.000Z",
      endAt: "2026-03-09T03:59:59.999Z",
    }).toString();
    const list = await exporterSession.request("/api/users?" + dateQuery);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ total: 1, items: [{ id: expUserA.id }] });
    for (const [locale, timezone, sheetName, usernameHeader, statusLabel, expectedTime] of [
      ["en-US", "America/New_York", "Users", "Username", "Active", "03/08/2026, 23:59:59"],
      ["ja-JP", "Asia/Tokyo", "ユーザー一覧", "ユーザー名", "有効", "2026/03/09 12:59:59"],
    ] as const) {
      const output = await exporterSession.request("/api/users/export?" + dateQuery, {
        headers: { "Accept-Language": locale, "X-Timezone": timezone },
      });
      expect(output.status).toBe(200);
      expect(output.headers.get("x-export-total-rows")).toBe("1");
      expect(decodeURIComponent(output.headers.get("content-disposition") ?? "")).toContain(
        sheetName,
      );
      const workbook = await parseXlsxResponse(output);
      expect(workbook.sheetName).toBe(sheetName);
      expect(workbook.headers[0]).toBe(usernameHeader);
      expect(workbook.rows).toHaveLength(1);
      expect(workbook.rows[0]?.[6]).toBe(statusLabel);
      expect(workbook.rows[0]?.[7]).toBe(expectedTime);
    }

    // 4. Audit Log captures `system:user:export`
    const auditLogs = await harness.db
      .select({ action: schema.sysAuditLogs.action, statusCode: schema.sysAuditLogs.statusCode })
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.userId, expUserA.id))
      .orderBy(desc(schema.sysAuditLogs.id));
    expect(
      auditLogs.some((log) => log.action === "system:user:export" && log.statusCode === 200),
    ).toBe(true);
  });
});
