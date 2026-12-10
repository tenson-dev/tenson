import { expect, type Page, test } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2E_ZH_CN,
  E2EAdminFixtures,
  loginViaUI,
  openLoginPage,
} from "./helpers/fixtures";

const namespace = createRunNamespace();
const mailpitUrl = process.env.E2E_MAILPIT_URL;

async function openAccountCenter(page: Page) {
  await page.getByRole("button", { name: "用户菜单" }).click();
  await page.getByRole("menuitem", { name: "个人中心" }).click();
  await expect(page.getByRole("heading", { name: "个人中心" })).toBeVisible();
}

async function signInWithRealtime(page: Page, username: string, password: string) {
  const connected = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/events/stream" && response.ok(),
  );
  await loginViaUI(page, { username, password });
  await connected;
}

async function seeRevokedAndReturnToLogin(page: Page) {
  const dialog = page.getByRole("dialog", { name: "当前会话已下线" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "前往登录页" }).click();
  await expect(page).toHaveURL(/\/login$/u);
}

test.describe("个人中心与账号安全", () => {
  let fixtures: E2EAdminFixtures;

  test.beforeAll(async () => {
    fixtures = await E2EAdminFixtures.create(namespace);
  });

  test.afterAll(async () => {
    if (!fixtures) return;
    try {
      await fixtures.cleanup();
    } finally {
      await fixtures.dispose();
    }
  });

  test("从用户菜单进入个人中心，更新姓名并刷新后保持最新值", async ({ page }) => {
    const { userAUsername: username, userAEmail: email, userPassword: password } = namespace;
    await fixtures.provisionUser({ username, email, password, name: "原显示姓名" });
    await loginViaUI(page, { username, password });
    await openAccountCenter(page);

    await page.getByRole("textbox", { name: "姓名", exact: true }).fill("新的显示姓名");
    await page.getByRole("button", { name: "保存资料" }).click();
    await expect(
      page.getByRole("region", { name: "通知" }).getByText("个人资料已保存"),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "姓名", exact: true })).toHaveValue(
      "新的显示姓名",
    );
    const menu = page.getByRole("button", { name: "用户菜单" });
    await menu.click();
    await expect(page.getByRole("menu").getByText("新的显示姓名", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.reload();
    await expect(page.getByRole("textbox", { name: "姓名", exact: true })).toHaveValue(
      "新的显示姓名",
    );
    const userMenu = page.getByRole("menu");
    // The menu can open only after its server-rendered trigger hydrates.
    await expect(async () => {
      if (!(await userMenu.isVisible())) await menu.click();
      await expect(userMenu.getByText("新的显示姓名", { exact: true })).toBeVisible({
        timeout: 500,
      });
    }).toPass({ timeout: 5000 });
  });

  test("改密及设备退出通过实时事件让另一浏览器下线", async ({ page, browser }) => {
    const { userBUsername: username, userBEmail: email, userPassword: password } = namespace;
    await fixtures.provisionUser({ username, email, password, name: "双设备用户" });
    const remoteContext = await browser.newContext({
      ...E2E_ZH_CN,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:138.0) Gecko/20100101 Firefox/138.0",
    });
    try {
      const remote = await remoteContext.newPage();
      await signInWithRealtime(remote, username, password);
      await loginViaUI(page, { username, password });
      await openAccountCenter(page);
      await page.getByRole("tab", { name: "修改密码" }).click();
      const exitOtherDevices = page.getByRole("switch", { name: "同时退出其他设备" });
      await expect(exitOtherDevices).toBeChecked();
      await exitOtherDevices.press("Space");
      await expect(exitOtherDevices).not.toBeChecked();
      await exitOtherDevices.press("Space");
      await expect(exitOtherDevices).toBeChecked();
      await page.getByLabel(/^当前密码/u).fill(password);
      await page.getByLabel(/^新密码/u).fill("Rotated123!");
      await page.getByLabel(/^确认新密码/u).fill("Different123!");
      await page.getByRole("button", { name: "修改密码", exact: true }).click();
      await expect(page.getByText("两次输入的新密码不一致")).toBeVisible();
      await page.getByLabel(/^确认新密码/u).fill("Rotated123!");
      await page.getByRole("button", { name: "修改密码", exact: true }).click();
      await seeRevokedAndReturnToLogin(remote);
      await expect(page.getByRole("heading", { name: "个人中心" })).toBeVisible();

      await signInWithRealtime(remote, username, "Rotated123!");
      await page.getByRole("tab", { name: "登录设备" }).click();
      const current = page.getByRole("list", { name: "活跃设备" }).getByRole("listitem").first();
      await expect(current).toContainText("当前设备");
      await expect(current.getByRole("button", { name: /退出设备/u })).toHaveCount(0);
      const exitDevice = page.getByRole("button", { name: /退出设备 Firefox/u });
      await exitDevice.click();
      const confirm = page.getByRole("alertdialog", { name: "退出此设备？" });
      await expect(confirm.getByText(/Firefox.*登录，IP/u)).toBeVisible();
      await confirm.getByRole("button", { name: "取消" }).click();
      await expect(confirm).toBeHidden();
      await exitDevice.click();
      await confirm.getByRole("button", { name: "确认退出" }).click();
      await seeRevokedAndReturnToLogin(remote);
      await expect(page.getByRole("button", { name: "退出其他全部设备" })).toBeDisabled();
    } finally {
      await remoteContext.close();
    }
  });

  test("从收件箱打开找回链接，设置新密码并重新登录", async ({ page, request }) => {
    test.skip(!mailpitUrl, "此流程需要 E2E_MAILPIT_URL 指向测试 SMTP 收件箱");
    const username = `${namespace.prefix}_reset`;
    const email = `${username}@e2e.example.test`;
    await fixtures.provisionUser({
      username,
      email,
      password: namespace.userPassword,
      name: "找回密码用户",
    });
    await openLoginPage(page);
    await page.getByRole("link", { name: "忘记密码？" }).click();
    await page.getByRole("textbox", { name: "邮箱" }).fill(email);
    await page.getByRole("button", { name: "发送重置邮件" }).click();
    await expect(page.getByRole("status").filter({ hasText: "申请已提交" })).toBeVisible();

    let messageId: string | undefined;
    await expect
      .poll(async () => {
        const response = await request.get(`${mailpitUrl}/api/v1/search`, {
          params: { query: `to:${email}` },
        });
        const result = (await response.json()) as { messages: { ID: string }[] };
        messageId = result.messages[0]?.ID;
        return messageId;
      })
      .toBeTruthy();
    const response = await request.get(`${mailpitUrl}/api/v1/message/${messageId}`);
    const mail = (await response.json()) as { Text: string };
    const link = mail.Text.match(/https?:\/\/\S+/u)?.[0];
    expect(link).toBeTruthy();

    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(link!, { waitUntil: "domcontentloaded" });
    await page.getByLabel(/^新密码/u).fill("Recovered123!");
    await page.getByLabel(/^确认新密码/u).fill("Recovered123!");
    await page.getByRole("button", { name: "重置密码" }).click();
    await expect(page).toHaveURL(/\/login$/u);
    expect(pageErrors.join("\n")).not.toMatch(/hydrat/i);
    await loginViaUI(page, { username, password: "Recovered123!" });
  });

  test("模拟登录时个人中心只读，结束模拟后恢复原操作者会话", async ({ page, request }) => {
    const username = `${namespace.prefix}_read`;
    const target = await fixtures.provisionUser({
      username,
      email: `${username}@e2e.example.test`,
      password: namespace.userPassword,
      name: "模拟登录用户",
    });
    expect(
      (
        await request.post("/api/auth/sign-in", {
          data: { username, password: namespace.userPassword },
        })
      ).ok(),
    ).toBe(true);
    await loginViaUI(page, {
      username: E2E_CONFIG.adminUsername,
      password: E2E_CONFIG.adminPassword,
    });
    const operator = await page.request.get("/api/me");
    await expect(operator).toBeOK();
    const { sessionId: operatorSessionId } = (await operator.json()) as { sessionId: string };
    expect(operatorSessionId).toEqual(expect.any(String));

    await expect(await page.request.post(`/api/users/${target.id}/impersonate`)).toBeOK();

    await page.goto("/account");
    const readOnly = page.getByText("模拟登录期间只能查看个人资料与安全设置。");
    await expect(readOnly).toBeVisible();
    await expect(page.getByRole("textbox", { name: "姓名", exact: true })).toBeDisabled();
    await expect(page.getByRole("textbox", { name: "手机号", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "保存资料" })).toBeDisabled();

    const passwordTab = page.getByRole("tab", { name: "修改密码" });
    // The URL visit exposes the server-rendered tabs before their handlers are attached.
    await expect(async () => {
      await passwordTab.click();
      await expect(passwordTab).toHaveAttribute("aria-selected", "true", { timeout: 500 });
    }).toPass({ timeout: 5000 });
    await expect(page.getByLabel(/^当前密码/u)).toBeDisabled();
    await expect(page.getByRole("switch", { name: "同时退出其他设备" })).toBeDisabled();

    await page.getByRole("tab", { name: "登录设备" }).click();
    await expect(page.getByRole("button", { name: /退出设备/u })).toBeDisabled();
    await expect(page.getByRole("button", { name: "退出其他全部设备" })).toBeDisabled();
    await expect(readOnly).toBeVisible();

    const stop = page.getByRole("button", { name: "结束模拟", exact: true });
    await stop.click();
    await expect(stop).toBeHidden();
    await expect(readOnly).toBeHidden();

    const restored = await page.request.get("/api/me");
    await expect(restored).toBeOK();
    expect(await restored.json()).toMatchObject({
      username: E2E_CONFIG.adminUsername,
      sessionId: operatorSessionId,
      impersonatedBy: null,
    });
  });
});
