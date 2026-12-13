import { expect, test } from "@playwright/test";

import { signIn, waitForTableReady } from "./helpers/fixtures";

test("操作审计支持筛选 202 已受理", async ({ page }) => {
  await signIn(page.request);
  await page.goto("/logs/audit");
  await waitForTableReady(page);
  await page.getByRole("button", { name: "状态码", exact: true }).first().click();
  const filtered = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.pathname === "/api/logs/audit" && url.searchParams.get("statusCode") === "202";
  });
  await page.getByText("202 已受理", { exact: true }).click();
  expect((await filtered).ok()).toBe(true);
  await expect(page).toHaveURL(/statusCode=202/);
});

test("个人中心操作可以按模块筛选", async ({ page }) => {
  await signIn(page.request);
  await page.goto("/logs/audit");
  await waitForTableReady(page);
  await page.getByRole("button", { name: "操作模块", exact: true }).click();
  const moduleOption = page.getByRole("option", { name: "个人中心", exact: true });
  await expect(moduleOption).toBeVisible();
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/logs/audit" &&
      new URL(r.url()).searchParams.get("action") === "me:",
  );
  await moduleOption.click();
  expect((await response).ok()).toBe(true);
});
