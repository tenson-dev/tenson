import { expect, type Page, test } from "@playwright/test";

import { createRunNamespace, E2E_CONFIG, openMenu } from "../helpers/fixtures";

async function solveCaptcha(page: Page) {
  const widget = page.locator("altcha-widget");
  await expect(widget).toBeVisible();
  await widget.getByRole("checkbox").click();
  await expect
    .poll(() =>
      widget.evaluate((element) =>
        (element as HTMLElement & { getState?: () => string }).getState?.(),
      ),
    )
    .toBe("verified");
}

async function waitForHydration(page: Page) {
  const locale = page.getByRole("button", { name: "语言", exact: true });
  await openMenu(locale);
  await page.keyboard.press("Escape");
  await expect(locale).toHaveAttribute("aria-expanded", "false");
}

async function login(page: Page, username: string, password: string, altcha: boolean) {
  await waitForHydration(page);
  await page.locator("#login-username").fill(username);
  await page.locator("#login-password").fill(password);
  if (altcha) await solveCaptcha(page);
  await page.getByRole("button", { name: "登录", exact: true }).click();
}

test("restricts a temporary password and returns to the requested page after changing it", async ({
  page,
}) => {
  const config = await page.request.get("/api/auth-config");
  const { captcha } = (await config.json()) as { captcha: { provider: string } };
  test.skip(
    captcha.provider === "cloudflare-turnstile",
    "Runs with CAPTCHA disabled or locally hosted ALTCHA",
  );
  const altcha = captcha.provider === "altcha";
  const ns = createRunNamespace();
  await page.goto("/login");
  await login(page, E2E_CONFIG.adminUsername, E2E_CONFIG.adminPassword, altcha);
  await expect(page).toHaveURL((url) => url.pathname === "/");
  const departments = await page.request.get("/api/departments");
  expect(departments.ok()).toBe(true);
  const { items } = (await departments.json()) as {
    items: { id: number; parentId: number | null }[];
  };
  const root = items.find((dept) => dept.parentId === null);
  expect(root).toBeDefined();
  const created = await page.request.post("/api/users", {
    data: {
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
      deptId: root!.id,
      mustChangePassword: true,
    },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const accountPath = "/account";
  try {
    expect((await page.request.post("/api/auth/sign-out")).ok()).toBe(true);
    await page.goto(accountPath);
    await expect(page).toHaveURL((url) => url.pathname === "/login");
    await login(page, ns.userAUsername, ns.userPassword, altcha);
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/change-password" && url.searchParams.get("redirect") === accountPath,
    );
    await expect(page.getByRole("heading", { name: "修改密码后继续" })).toBeVisible();
    await page.reload();
    await waitForHydration(page);
    await expect(page.locator("#current-password")).toBeEditable();

    const updated = `Replacement!${ns.suffix}9`;
    await page.locator("#current-password").fill(ns.userPassword);
    await page.locator("#new-password").fill(updated);
    await page.locator("#confirm-new-password").fill(updated);
    const changed = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/me/password" && res.request().method() === "POST",
    );
    await page.locator('form button[type="submit"]').click();
    expect((await changed).status()).toBe(200);
    await expect(page).toHaveURL((url) => url.pathname === accountPath);
    expect((await page.request.get("/api/me")).ok()).toBe(true);
  } finally {
    await page.request.post("/api/auth/sign-out");
    await page.goto("/login");
    await login(page, E2E_CONFIG.adminUsername, E2E_CONFIG.adminPassword, altcha);
    await expect(page).toHaveURL((url) => url.pathname === "/");
    expect((await page.request.delete(`/api/users/${id}`)).ok()).toBe(true);
  }
});

test("uses a fresh self-hosted proof for the password recovery form", async ({ page }) => {
  const config = (await (await page.request.get("/api/auth-config")).json()) as {
    captcha: { provider: string };
  };
  test.skip(config.captcha.provider !== "altcha", "Requires CAPTCHA_PROVIDER=altcha");
  await page.goto("/forgot-password");
  await waitForHydration(page);
  await page.locator("#recovery-email").fill("unknown@example.com");
  await solveCaptcha(page);
  const posted = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/api/auth/forgot-password" &&
      res.request().method() === "POST",
  );
  await page.locator('form button[type="submit"]').click();
  const response = await posted;
  expect(response.status()).toBe(200);
  expect(response.request().headers()["x-captcha-response"]).toBeTruthy();
  await expect(page.locator("output")).toBeVisible();
});
