import { expect, test } from "@playwright/test";

import { createRunNamespace, E2E_CONFIG, loginViaUI } from "./helpers/fixtures";

test("用户在个人中心创建、使用并吊销 API Key", async ({ page, request }) => {
  const { prefix } = createRunNamespace();
  await loginViaUI(page, {
    username: E2E_CONFIG.adminUsername,
    password: E2E_CONFIG.adminPassword,
  });
  await page.goto("/account?tab=tokens");
  await page.getByRole("button", { name: "创建令牌", exact: true }).click();
  const form = page.getByRole("dialog", { name: "创建令牌", exact: true });
  await form.getByRole("textbox", { name: "令牌名称" }).fill(prefix);
  await form.getByRole("radio", { name: "自定义" }).click();
  await form.getByRole("textbox", { name: /过期时间/ }).fill("2099-01-01 12:00:00");
  await form.getByRole("checkbox", { name: "系统参数", exact: true }).check();
  const result = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/me/api-keys" &&
      response.request().method() === "POST",
  );
  await form.getByRole("button", { name: "创建令牌", exact: true }).click();
  const issued = await result;
  expect(issued.status()).toBe(201);
  const key = (await issued.json()) as { id: string; token: string; prefix: string };

  try {
    const revealed = page.getByRole("dialog", { name: "API Key 已创建" });
    await expect(revealed.locator("code")).toHaveText(/^tak_[a-zA-Z0-9_-]{43}$/);
    const headers = { Authorization: `Bearer ${key.token}` };
    await expect(await request.get("/api/configs", { headers })).toBeOK();
    expect((await request.get("/api/users", { headers })).status()).toBe(403);
    await page.reload();
    const row = page.getByRole("listitem").filter({ hasText: prefix });
    await expect(row.getByText(key.prefix + "…", { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "API Key 已创建" })).toHaveCount(0);
    await row.getByRole("button", { name: "吊销令牌" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "吊销令牌" }).click();
    await expect(row.getByText("已吊销")).toBeVisible();
    expect((await request.get("/api/configs", { headers })).status()).toBe(401);
  } finally {
    await page.request.delete(`/api/me/api-keys/${key.id}`);
  }
});
