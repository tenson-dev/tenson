import { expect, test } from "@playwright/test";

import { E2E_CONFIG, loginViaUI } from "../helpers/fixtures";

test("缓存监控可切换权限快照与数据字典命名空间", async ({ page }) => {
  await loginViaUI(page, {
    username: E2E_CONFIG.adminUsername,
    password: E2E_CONFIG.adminPassword,
  });
  const sidebar = page.getByRole("navigation", { name: "后台导航" });
  await sidebar.getByRole("button", { name: "系统监控", exact: true }).click();
  await sidebar.getByRole("link", { name: "缓存监控", exact: true }).click();

  await expect(page.getByRole("heading", { name: "缓存监控", exact: true })).toBeVisible();
  const namespaces = page.getByRole("complementary").filter({
    has: page.getByText("受控业务命名空间", { exact: true }),
  });
  await expect(namespaces.getByRole("button", { name: /^权限快照/u })).toBeVisible();
  await expect(namespaces.getByText("ba:*", { exact: true })).toHaveCount(0);

  const scanned = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/monitor/cache/keys" && url.searchParams.get("namespace") === "dict"
    );
  });
  await namespaces.getByRole("button", { name: /^数据字典/u }).click();
  expect((await scanned).status()).toBe(200);
  await expect(page.getByRole("heading", { name: /^数据字典/u })).toBeVisible();
});
