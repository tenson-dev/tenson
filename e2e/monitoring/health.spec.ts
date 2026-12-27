import { expect, test } from "@playwright/test";

import { signIn } from "../helpers/fixtures";

test("就绪探针返回依赖状态，工作台概览支持故障后重试恢复", async ({ page }) => {
  await signIn(page.request);

  const readyz = await page.request.get("/readyz");
  expect(readyz.status()).toBe(200);
  await expect(readyz.json()).resolves.toMatchObject({
    status: "ok",
    checks: {
      database: { ok: true },
      redis: { ok: true },
      objectStorage: { ok: true },
    },
  });

  let ok = false;
  await page.route("**/api/dashboard/overview*", (route) => {
    if (!ok) {
      return route.fulfill({
        status: 503,
        json: { code: "SERVICE_UNAVAILABLE", message: "Overview unavailable" },
      });
    }
    return route.continue();
  });

  await page.goto("/");
  const retry = page.getByRole("button", { name: "重试", exact: true });
  await expect(retry).toBeVisible();

  ok = true;
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(page.getByRole("region", { name: "关键指标概览" })).toBeVisible();
});
