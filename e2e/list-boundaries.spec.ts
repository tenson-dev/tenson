import { type APIRequestContext, expect, test } from "@playwright/test";

import { E2E_CONFIG } from "./helpers/fixtures";

async function signIn(
  request: APIRequestContext,
  username = E2E_CONFIG.adminUsername,
  password = E2E_CONFIG.adminPassword,
) {
  await expect(await request.post("/api/auth/sign-in", { data: { username, password } })).toBeOK();
}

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
  await item.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page.locator("#dict-item-value")).toHaveValue("announcement");
  await expect(page.locator("#dict-item-value")).toBeDisabled();
  expect(new Set(requests)).toEqual(new Set(["/api/dictionaries/" + target.id + "/items"]));
});

test("新建公告使用公告类型字典的有效默认项", async ({ page }) => {
  await signIn(page.request);
  await page.route("**/api/dictionaries/by-code/sys_notice_type", async (route) => {
    const response = await route.fetch();
    const data = (await response.json()) as { items: { value: string; isDefault: boolean }[] };
    for (const item of data.items) item.isDefault = item.value === "announcement";
    await route.fulfill({ response, json: data });
  });
  await page.goto("/system/notices");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toBeVisible();
  await page.getByRole("button", { name: "新增公告", exact: true }).click();
  const type = page.locator("#notice-type");
  await expect(type).toHaveText("公告");
  await type.click();
  await page.getByRole("option", { name: "通知", exact: true }).click();
  await expect(type).toHaveText("通知");
});

test("失效页码回到最后一页并保留关键词和每页条数", async ({ page }) => {
  await signIn(page.request);
  await page.goto("/system/roles?keyword=super_admin&pageSize=10&page=2");
  await expect(page.locator("tbody")).toContainText("super_admin");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toContainText(
    "共 1 条",
  );
  const params = new URL(page.url()).searchParams;
  expect(params.has("page")).toBe(false);
  expect(params.get("pageSize")).toBe("10");
  expect(params.get("keyword")).toBe("super_admin");
});
