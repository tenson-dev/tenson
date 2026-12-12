import { expect, test } from "@playwright/test";

import { signIn } from "./helpers/fixtures";

test("导出抽屉显示服务端门槛，并能从 20 条失败记录翻到有效文件", async ({ page }) => {
  await signIn(page.request);
  const jobs = Array.from({ length: 21 }, (_, index) => {
    const completed = index === 20;
    return {
      id: 21 - index,
      bizType: "users",
      fileName: "用户列表" + (21 - index) + ".xlsx",
      status: completed ? "completed" : "failed",
      totalRows: 3,
      fileId: completed ? 1 : null,
      errorMessage: null,
      expiresAt: completed ? new Date(Date.now() + 3600000).toISOString() : null,
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    };
  });
  let total = 0;
  await page.route(/\/api\/exports\?/, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const current = Number(params.get("page"));
    const size = Number(params.get("pageSize"));
    await route.fulfill({
      json: {
        page: current,
        pageSize: size,
        total,
        activeCount: 0,
        syncExportMaxRows: 1,
        items: jobs.slice(0, total).slice((current - 1) * size, current * size),
      },
    });
  });
  const ready = page.waitForResponse(/\/api\/exports\?/);
  await page.goto("/");
  await ready;
  await page.getByRole("button", { name: "我的导出记录", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "我的导出记录" });
  await expect(drawer.getByText(/超过 1 条数据/)).toBeVisible();

  total = jobs.length;
  await drawer.getByRole("button", { name: "刷新导出记录" }).click();
  await expect(drawer.getByTestId("export-job-21")).toBeVisible();
  await drawer.getByRole("button", { name: "下一页" }).click();
  const oldest = drawer.getByTestId("export-job-1");
  await expect(oldest.getByRole("button", { name: "受控下载" })).toBeEnabled();
  await drawer.getByRole("button", { name: "上一页" }).click();
  await expect(drawer.getByTestId("export-job-21")).toBeVisible();
});
