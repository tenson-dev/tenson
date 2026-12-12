import { expect, test } from "@playwright/test";

import { createRunNamespace, E2EAdminFixtures, signIn } from "./helpers/fixtures";
import { readWorkbook } from "./helpers/workbook";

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
  },
] as const;

for (const labels of locales) {
  test(`用户导入按 ${labels.locale} 下载模板，直接上传并核对新增与重复校验`, async ({
    page,
    request,
    baseURL,
  }) => {
    const namespace = createRunNamespace();
    const fixtures = await E2EAdminFixtures.create(namespace, baseURL);
    try {
      await signIn(request);
      const role = await request.post("/api/roles", {
        data: {
          code: namespace.roleCode,
          name: namespace.roleName,
          dataScope: "DEPT",
          permissionCodes: ["system:user:list", "system:user:import", "system:dept:list"],
        },
      });
      expect(role.status()).toBe(201);
      const createdRole = (await role.json()) as { id: number; code: string };
      fixtures.trackRole(createdRole);
      await fixtures.provisionUser({
        username: namespace.userAUsername,
        name: namespace.userAName,
        email: namespace.userAEmail,
        password: namespace.userPassword,
        roleIds: [createdRole.id],
      });
      await signIn(page.request, namespace.userAUsername, namespace.userPassword);
      await expect(
        await page.request.patch("/api/me/preferences", {
          data: { locale: labels.locale, timezone: "UTC" },
        }),
      ).toBeOK();

      const connected = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/events/stream" && response.ok(),
      );
      await page.goto("/system/users");
      await connected;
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
        "",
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
      expect(writes).toEqual(["/api/users/import", "/api/users/import"]);
    } finally {
      try {
        await fixtures.cleanup();
      } finally {
        await fixtures.dispose();
      }
    }
  });
}
