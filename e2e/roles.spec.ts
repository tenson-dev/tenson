import { expect, test } from "@playwright/test";

import { signIn, waitForTableReady } from "./helpers/fixtures";

test("失效页码回到最后一页并保留关键词和每页条数", async ({ page }) => {
  await signIn(page.request);
  await page.goto("/system/roles?keyword=super_admin&pageSize=10&page=2");
  await waitForTableReady(page);
  await expect(page.locator("tbody")).toContainText("super_admin");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toContainText(
    "共 1 条",
  );
  const params = new URL(page.url()).searchParams;
  expect(params.has("page")).toBe(false);
  expect(params.get("pageSize")).toBe("10");
  expect(params.get("keyword")).toBe("super_admin");
});
