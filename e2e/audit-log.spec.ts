import { expect, test } from "@playwright/test";

import { signIn } from "./helpers/fixtures";

test("操作审计支持筛选 202 已受理", async ({ page }) => {
  await signIn(page.request);
  await page.goto("/logs/audit");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toBeVisible();
  await page.getByRole("button", { name: "状态码", exact: true }).first().click();
  const filtered = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.pathname === "/api/logs/audit" && url.searchParams.get("statusCode") === "202";
  });
  await page.getByText("202 已受理", { exact: true }).click();
  expect((await filtered).ok()).toBe(true);
  await expect(page).toHaveURL(/statusCode=202/);
});
