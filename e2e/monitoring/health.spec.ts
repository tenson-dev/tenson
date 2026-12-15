import { expect, test } from "@playwright/test";

import { signIn } from "../helpers/fixtures";

test("刷新检测后服务状态随缓存故障和恢复同步变化", async ({ page }) => {
  await signIn(page.request);
  let ok = true;
  await page.route("**/readyz", (route) =>
    route.fulfill({
      status: ok ? 200 : 503,
      json: {
        status: ok ? "ok" : "degraded",
        timestamp: new Date().toISOString(),
        checks: {
          database: { ok: true, latencyMs: 3 },
          redis: { ok, latencyMs: ok ? 8 : 987 },
          objectStorage: { ok: true, latencyMs: 5 },
        },
      },
    }),
  );
  await page.goto("/");
  const health = page
    .locator("section")
    .filter({ has: page.getByText("服务健康状态", { exact: true }) });
  const refresh = health.getByRole("button", { name: "刷新检测" });
  await expect(health.getByText("正常", { exact: true })).toHaveCount(4);
  ok = false;
  await refresh.click();
  await expect(health.getByText("异常", { exact: true })).toHaveCount(2);
  await expect(health).toContainText("987 ms");
  ok = true;
  await refresh.click();
  await expect(health.getByText("正常", { exact: true })).toHaveCount(4);
  await expect(health).not.toContainText("987 ms");
});
