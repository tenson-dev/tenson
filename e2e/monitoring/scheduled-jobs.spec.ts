import { expect, test } from "@playwright/test";

import { signIn } from "../helpers/fixtures";

test("定时任务的操作列在各档密度下都保留按钮两侧的内边距", async ({ page }) => {
  await signIn(page.request);
  await page.setViewportSize({ width: 1200, height: 860 });
  // 两种状态的按钮文案长度不同，较宽的操作组不一定在第一行。
  const items = ["enabled", "paused"].map((status, index) => ({
    id: index + 1,
    name: `模拟任务 ${index + 1}`,
    jobGroup: "system",
    handlerKey: "cleanup",
    cronExpression: "0 2 * * *",
    retryAttempts: 3,
    updatedAt: "2026-01-01T00:00:00Z",
    status,
  }));
  await page.route("**/api/monitor/jobs?*", (route) =>
    route.fulfill({ json: { items, total: items.length } }),
  );
  await page.goto("/monitor/jobs");
  const table = page.getByRole("main").getByRole("table");
  const cells = table
    .locator("tbody td:last-child")
    .filter({ has: page.locator('button[aria-haspopup="menu"]') });
  await expect(cells).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);

  for (const density of ["default", "comfortable", "compact"]) {
    if (density !== "default") {
      await page.getByRole("button", { name: /视图设置|View settings|表示設定/ }).click();
      await page
        .getByRole("radio", {
          name: density === "comfortable" ? /宽松|Comfortable|ゆったり/ : /紧凑|Compact|コンパクト/,
        })
        .click();
      await page.keyboard.press("Escape");
    }
    await expect(table).toHaveAttribute("data-density", density);
    await expect
      .poll(() =>
        cells.evaluateAll((elements) =>
          elements.map((cell) => {
            const rect = cell.getBoundingClientRect();
            const style = getComputedStyle(cell);
            const buttons = cell.querySelectorAll("button");
            const first = cell.querySelector("button")!.getBoundingClientRect();
            const trigger = cell
              .querySelector('button[aria-haspopup="menu"]')!
              .getBoundingClientRect();
            return {
              count: buttons.length,
              fitsLeft: first.left >= rect.left + parseFloat(style.paddingLeft) - 0.5,
              fitsRight:
                Math.abs(rect.right - trigger.right - parseFloat(style.paddingRight)) < 0.5,
              sameLine: first.top === trigger.top,
            };
          }),
        ),
      )
      .toEqual(items.map(() => ({ count: 3, fitsLeft: true, fitsRight: true, sameLine: true })));
  }
});

test("任务分组和日志筛选使用完整的定时任务选项", async ({ page }) => {
  await signIn(page.request);
  const items = Array.from({ length: 105 }, (_, index) => ({
    id: 105 - index,
    name: "模拟任务" + String(105 - index).padStart(3, "0"),
    jobGroup: index < 100 ? "system" : "验收",
  }));
  await page.route("**/api/monitor/jobs/options", (route) => route.fulfill({ json: { items } }));
  await page.goto("/monitor/jobs");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toBeVisible();
  await page.getByRole("button", { name: "分组", exact: true }).click();
  await expect(page.getByRole("menuitemradio", { name: "验收" })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "default" })).toHaveCount(0);
  await page.goto("/monitor/job-logs");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toBeVisible();
  await page.locator("main").getByRole("button", { name: "定时任务", exact: true }).click();
  await page.getByPlaceholder("定时任务", { exact: true }).fill("模拟任务002");
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/monitor/job-logs" && url.searchParams.get("jobId") === "2";
  });
  await page.getByRole("option", { name: "模拟任务002" }).click();
  expect((await filtered).ok()).toBe(true);
  await expect(page).toHaveURL(/jobId=2/);
});
