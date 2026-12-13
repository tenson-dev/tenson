import { expect, test } from "@playwright/test";

import { createRunNamespace, E2EAdminFixtures, E2E_CONFIG, signIn } from "./helpers/fixtures";
import { readExportWorkbook, readWorkbook } from "./helpers/workbook";

const locales = [
  {
    locale: "zh-CN",
    open: "导入用户",
    title: "批量导入用户",
    download: "下载导入模板",
    template: "用户导入模板.xlsx",
    sheets: ["用户导入数据", "填写说明"],
    choose: "选择 .xlsx 文件",
    submit: "开始导入",
    success: "新增 1 条，更新 0 条，跳过 0 条。",
    error: "校验失败，未写入任何数据",
    summary: "共 1 行，1 行出错（2 处错误）。",
    reportButton: "下载错误报告 (.xlsx)",
    reportName: /^用户导入错误报告_\d{8}_\d{6}\.xlsx$/u,
    reportSheet: "导入错误明细",
    sourceRow: "原行号",
    details: "错误原因",
    duplicate: "已存在",
  },
  {
    locale: "en-US",
    open: "Import users",
    title: "Import users",
    download: "Download import template",
    template: "User import template.xlsx",
    sheets: ["User import data", "Instructions"],
    choose: "Choose .xlsx file",
    submit: "Start import",
    success: "Created 1, updated 0, skipped 0.",
    error: "Validation failed. No data was imported.",
    summary: "1 of 1 rows failed (2 errors).",
    reportButton: "Download error report (.xlsx)",
    reportName: /^User import error report_\d{8}_\d{6}\.xlsx$/u,
    reportSheet: "Import errors",
    sourceRow: "Original row",
    details: "Error details",
    duplicate: "already exists",
  },
  {
    locale: "ja-JP",
    open: "ユーザーをインポート",
    title: "ユーザーを一括インポート",
    download: "インポート用テンプレートをダウンロード",
    template: "ユーザーインポート用テンプレート.xlsx",
    sheets: ["ユーザーインポート", "入力ガイド"],
    choose: ".xlsx ファイルを選択",
    submit: "インポートを開始",
    success: "新規追加 1 件、更新 0 件、スキップ 0 件。",
    error: "検証に失敗しました。データは取り込まれていません。",
    summary: "1 行中 1 行にエラーがあります（2 件）。",
    reportButton: "エラーレポートをダウンロード（.xlsx）",
    reportName: /^ユーザーインポートエラーレポート_\d{8}_\d{6}\.xlsx$/u,
    reportSheet: "インポートエラー",
    sourceRow: "元の行番号",
    details: "エラー内容",
    duplicate: "既に使用されています",
  },
] as const;

for (const labels of locales) {
  test(`用户导入按 ${labels.locale} 下载模板，核对新增与重复校验并读回错误报告`, async ({
    page,
    baseURL,
  }) => {
    // Reports retain their owner for 24 hours, so only the imported User is temporary.
    await signIn(page.request);
    const me = await page.request.get("/api/me");
    await expect(me).toBeOK();
    const { locale, timezone } = (await me.json()) as {
      locale: string | null;
      timezone: string | null;
    };
    const namespace = createRunNamespace();
    const fixtures = await E2EAdminFixtures.create(namespace, baseURL);
    try {
      await expect(
        await page.request.patch("/api/me/preferences", {
          data: { locale: labels.locale, timezone: "UTC" },
        }),
      ).toBeOK();
      await page.context().addCookies([
        { name: "admin-locale", value: labels.locale, url: E2E_CONFIG.baseURL },
        { name: "admin-timezone", value: "UTC", url: E2E_CONFIG.baseURL },
      ]);

      const loaded = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/users" && response.ok(),
      );
      await page.goto("/system/users");
      await loaded;
      await page.getByRole("button", { name: labels.open, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: labels.title, exact: true });
      await expect(dialog.getByText(/10 MiB/u)).toBeVisible();

      const download = page.waitForEvent("download");
      const templateRequest = page.waitForRequest("**/api/users/import/template");
      await dialog.getByRole("button", { name: labels.download, exact: true }).click();
      const template = await download;
      expect(template.suggestedFilename()).toBe(labels.template);
      expect((await templateRequest).headers()).toMatchObject({
        "accept-language": labels.locale,
        "x-timezone": "UTC",
      });
      const workbook = await readWorkbook(template);
      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(labels.sheets);
      const [sheet, guide] = workbook.worksheets;
      expect(sheet!.rowCount).toBe(1);
      expect(guide!.rowCount).toBeGreaterThan(8);
      sheet!.addRow([
        namespace.userBUsername,
        namespace.userBName,
        namespace.userBEmail,
        "+8613811112222",
        namespace.userPassword,
        String(await fixtures.getRootDepartmentId()),
      ]);
      const file = {
        name: "users.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
      };
      const writes: string[] = [];
      page.on("request", (sent) => {
        const path = new URL(sent.url()).pathname;
        if (
          sent.method() === "POST" &&
          (path.startsWith("/api/files") ||
            path.startsWith("/api/attachments") ||
            path === "/api/users/import")
        )
          writes.push(path);
      });
      const submit = async () => {
        const chooser = page.waitForEvent("filechooser");
        await dialog.getByRole("button", { name: labels.choose, exact: true }).click();
        await (await chooser).setFiles(file);
        const response = page.waitForResponse("**/api/users/import");
        await dialog.getByRole("button", { name: labels.submit, exact: true }).click();
        return response;
      };

      const accepted = await submit();
      expect(accepted.status()).toBe(200);
      expect(accepted.request().headers()).toMatchObject({
        "accept-language": labels.locale,
        "x-timezone": "UTC",
      });
      expect(accepted.request().headers()["idempotency-key"]).toBeUndefined();
      await expect(dialog.getByText(labels.success, { exact: true })).toBeVisible();
      const list = await page.request.get("/api/users", {
        params: { keyword: namespace.userBUsername },
      });
      expect(await list.json()).toMatchObject({
        total: 1,
        items: [{ username: namespace.userBUsername, name: namespace.userBName }],
      });
      const rejected = await submit();
      expect(rejected.status()).toBe(422);
      await expect(dialog.getByText(labels.error, { exact: true })).toBeVisible();
      await expect(dialog.getByText(labels.summary, { exact: true })).toBeVisible();
      await expect(dialog).not.toContainText(namespace.userPassword);
      await expect(dialog).not.toContainText("13811112222");
      const { errorReportFileId, errorReportFileName } = (await rejected.json()) as {
        errorReportFileId: number;
        errorReportFileName: string;
      };
      const [report, link] = await Promise.all([
        page.waitForEvent("download"),
        page.waitForResponse(`**/api/users/import/error-reports/${errorReportFileId}/download-url`),
        dialog.getByRole("button", { name: labels.reportButton, exact: true }).click(),
      ]);
      expect(link.status()).toBe(200);
      expect(report.suggestedFilename()).toBe(errorReportFileName);
      expect(report.suggestedFilename()).toMatch(labels.reportName);
      const { sheetName, headers, rows } = await readExportWorkbook(report);
      expect(sheetName).toBe(labels.reportSheet);
      expect(headers).toEqual([
        labels.sourceRow,
        ...Array.from({ length: 8 }, (_, index) => sheet!.getRow(1).getCell(index + 1).text),
        labels.details,
      ]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.slice(0, 6)).toEqual([
        "2",
        namespace.userBUsername,
        namespace.userBName,
        namespace.userBEmail,
        "******",
        "******",
      ]);
      const reasons = rows[0]!.at(-1)!;
      expect(reasons).toContain(namespace.userBUsername);
      expect(reasons).toContain(namespace.userBEmail);
      expect(reasons).toContain(labels.duplicate);
      expect(reasons).not.toContain(namespace.userPassword);
      expect(reasons).not.toContain("13811112222");
      expect(writes).toEqual(["/api/users/import", "/api/users/import"]);
    } finally {
      try {
        await expect(
          await page.request.patch("/api/me/preferences", { data: { locale, timezone } }),
        ).toBeOK();
      } finally {
        try {
          await fixtures.cleanup();
        } finally {
          await fixtures.dispose();
        }
      }
    }
  });
}
