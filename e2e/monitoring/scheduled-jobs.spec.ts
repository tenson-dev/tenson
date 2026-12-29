import { expect, test } from "@playwright/test";

import { createRunNamespace, openMenu, signIn, waitForTableReady } from "../helpers/fixtures";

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
  await waitForTableReady(page);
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
  await waitForTableReady(page);
  await page.getByRole("button", { name: "分组", exact: true }).click();
  await expect(page.getByRole("menuitemradio", { name: "验收" })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "default" })).toHaveCount(0);
  await page.goto("/monitor/job-logs");
  await waitForTableReady(page);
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

test("只保存备注时保留另一窗口刚暂停的调度", async ({ page }) => {
  await signIn(page.request);
  const name = "例行检查-" + createRunNamespace().suffix;
  const created = await page.request.post("/api/monitor/jobs", {
    data: {
      name,
      handlerKey: "system.health-check",
      jobGroup: "ops",
      cronExpression: "0 10 * * 1",
      status: "enabled",
      retryAttempts: 1,
    },
  });
  await expect(created).toBeOK();
  const { id } = (await created.json()) as { id: number };
  const path = "/api/monitor/jobs/" + id;
  try {
    await page.goto("/monitor/jobs");
    await waitForTableReady(page);
    // The same row is visible before filtering. Wait for the new list before opening its menu.
    const keyword = "系统健康巡检";
    const filtered = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/monitor/jobs" && url.searchParams.get("keyword") === keyword;
    });
    await page.getByPlaceholder("搜索任务名称、分组、处理器或备注…").fill(keyword);
    await expect(page).toHaveURL((url) => url.searchParams.get("keyword") === keyword);
    expect((await filtered).ok()).toBe(true);
    const row = page.getByRole("row").filter({ hasText: name });
    await openMenu(row.getByRole("button", { name: `${name} (#${id}) 的操作`, exact: true }));
    await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "备注" }).fill("维护中");
    await expect(
      await page.request.patch(path + "/status", { data: { status: "paused" } }),
    ).toBeOK();
    await dialog.getByRole("button", { name: "保存修改" }).click();
    await expect(dialog).toBeHidden();
    const list = await page.request.get("/api/monitor/jobs", { params: { keyword: name } });
    expect(await list.json()).toMatchObject({
      items: [{ id, status: "paused", nextRunAt: null, remark: "维护中" }],
    });
  } finally {
    await expect(await page.request.delete(path)).toBeOK();
  }
});
