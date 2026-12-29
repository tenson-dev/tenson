import { expect, test } from "@playwright/test";

import { signIn } from "./helpers/fixtures";

test("用户状态字典和字典项保留编辑入口，隐藏删除入口", async ({ page }) => {
  await signIn(page.request);
  await page.goto("/system/dictionaries?keyword=sys_user_status");

  await expect(page.getByRole("button", { name: "复制字典编码", exact: true })).toHaveText(
    "sys_user_status",
  );
  await expect(page.getByRole("button", { name: "编辑字典", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: /^删除(?: |$)/ })).toHaveCount(0);
  for (const value of ["active", "disabled"]) {
    const row = page.getByRole("row").filter({ hasText: value });
    await expect(row.getByRole("button", { name: `编辑 ${value}`, exact: true })).toBeEnabled();
    await expect(
      row.getByRole("button", { name: `复制字典值 ${value}`, exact: true }),
    ).toBeEnabled();
    await expect(row.locator('button[aria-haspopup="menu"]')).toHaveCount(0);
  }
});

test("指定第二页的字典时只加载该字典，并在编辑时使用同一字典项", async ({ page }) => {
  await signIn(page.request);
  const response = await page.request.get("/api/dictionaries", {
    params: { keyword: "sys_notice_type" },
  });
  const {
    items: [target],
  } = (await response.json()) as {
    items: { id: number; code: string; name: string; translations: Record<string, string> }[];
  };
  if (!target) throw new Error("Missing sys_notice_type in the E2E seed");
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/dictionaries\/\d+\/items$/.test(path)) requests.push(path);
  });
  // Keep the real detail endpoint and put its parent just beyond the first page of the directory.
  const types = Array.from({ length: 100 }, (_, index) => ({
    ...target,
    id: 10000 + index,
    code: "extra_" + index,
    name: "测试类型" + index,
    translations: {},
  }));
  types.push(target);
  await page.route(/\/api\/dictionaries\?/, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const current = Number(params.get("page"));
    const size = Number(params.get("pageSize"));
    await route.fulfill({
      json: {
        items: types.slice((current - 1) * size, current * size),
        total: types.length,
        page: current,
        pageSize: size,
      },
    });
  });
  await page.goto("/system/dictionaries?typeId=" + target.id);
  await expect(
    page.locator("button[aria-current=true]").filter({ hasText: target.code }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: target.name, exact: true })).toBeVisible();
  const item = page.getByRole("row").filter({ hasText: "announcement" });
  await item.getByRole("button", { name: "编辑 announcement", exact: true }).click();
  await expect(page.locator("#dict-item-value")).toHaveValue("announcement");
  await expect(page.locator("#dict-item-value")).toBeDisabled();
  expect(new Set(requests)).toEqual(new Set(["/api/dictionaries/" + target.id + "/items"]));
});
