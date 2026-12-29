import { expect, test } from "@playwright/test";

import {
  createRunNamespace,
  E2EAdminFixtures,
  E2E_CONFIG,
  openMenu,
  signIn,
  waitForTableReady,
} from "./helpers/fixtures";

const adminCredentials = {
  username: E2E_CONFIG.adminUsername,
  password: E2E_CONFIG.adminPassword,
};

test("keeps the Session on 403 and returns to the original location after a subsequent 401", async ({
  context,
  page,
}) => {
  await signIn(page.request);
  const settingsPath = "/system/settings?group=branding#settings";
  let rejectedRequests = 0;
  await page.route("**/api/settings", (route) => {
    rejectedRequests += 1;
    return route.fulfill({
      status: 403,
      json: { code: "FORBIDDEN", message: "Permission denied" },
    });
  });
  await page.goto(settingsPath);
  await expect(page.getByRole("region", { name: "通知" }).getByText("暂无访问权限")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(settingsPath.replace("?", "\\?")));
  await expect(await page.request.get("/api/me")).toBeOK();
  expect(rejectedRequests).toBe(1);

  await page.unroute("**/api/settings");
  await context.clearCookies({ name: "sid" });
  const unauthorized = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/settings" && response.status() === 401,
  );
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await unauthorized;
  await expect(page).toHaveURL(
    (url) => url.pathname === "/login" && url.searchParams.get("redirect") === settingsPath,
  );
  await page.locator("#login-username").fill(adminCredentials.username);
  await page.locator("#login-password").fill(adminCredentials.password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(settingsPath.replace("?", "\\?")));
});

test("redirects an expired Session when route preloading receives a 401", async ({
  page,
  context,
}) => {
  await signIn(page.request);
  const connected = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/events/stream" && response.ok(),
  );
  await page.goto("/account");
  await connected;
  await context.clearCookies({ name: "sid" });

  const unauthorized = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/me" && response.status() === 401,
  );
  await page
    .getByRole("navigation", { name: "后台导航" })
    .getByRole("link", { name: "工作台", exact: true })
    .hover();
  await unauthorized;
  await expect(page).toHaveURL(
    (url) => url.pathname === "/login" && url.searchParams.get("redirect") === "/account",
  );
});

test("reports a Dictionary directory 403 once without expiring the Session", async ({ page }) => {
  await signIn(page.request);
  let denied = 0;
  await page.route(/\/api\/dictionaries(?:\?|$)/u, (route) => {
    denied += 1;
    return route.fulfill({
      status: 403,
      json: { code: "FORBIDDEN", message: "Permission denied" },
    });
  });
  await page.goto("/system/dictionaries");
  await expect(page.getByRole("region", { name: "通知" }).getByText("暂无访问权限")).toBeVisible();
  expect(denied).toBe(1);
  await expect(await page.request.get("/api/me")).toBeOK();
});

test("synchronizes Impersonation start, stop and logout between browser tabs", async ({
  page,
  context,
}) => {
  const namespace = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(namespace);
  try {
    await fixtures.provisionUser({
      username: namespace.userAUsername,
      name: namespace.userAName,
      email: namespace.userAEmail,
      password: namespace.userPassword,
    });
    await signIn(page.request);
    await page.goto(`/system/users?keyword=${namespace.userAUsername}`);
    await waitForTableReady(page);
    const sibling = await context.newPage();
    const connected = sibling.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/events/stream" && response.ok(),
    );
    await sibling.goto("/");
    await connected;

    const actions = page.getByRole("row").filter({ hasText: namespace.userAUsername });
    await openMenu(
      actions.getByRole("button", { name: `${namespace.userAUsername} 的操作`, exact: true }),
    );
    await page.getByRole("menuitem", { name: "模拟登录", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "开始模拟登录", exact: true })
      .click();
    await expect(sibling.getByRole("alert").filter({ hasText: namespace.userAName })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: namespace.userAName })).toBeVisible();

    await sibling.getByRole("button", { name: "结束模拟", exact: true }).click();
    await expect(page.getByRole("button", { name: "结束模拟", exact: true })).toBeHidden();
    await expect(page.getByRole("heading", { name: /你好，/ })).toBeVisible();
    expect(await (await page.request.get("/api/me")).json()).toMatchObject({
      username: adminCredentials.username,
      impersonatedBy: null,
    });

    await page.getByRole("button", { name: "快捷搜索菜单" }).click();
    await page.getByRole("option", { name: "退出登录", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/u);
    await expect(sibling).toHaveURL(/\/login$/u);
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});

test("synchronizes logout through storage events when BroadcastChannel is unavailable", async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(window, "BroadcastChannel", { value: undefined });
  });
  await signIn(page.request);
  await page.goto("/");
  const sibling = await context.newPage();
  await sibling.goto("/account");
  await openMenu(sibling.getByRole("button", { name: "用户菜单" }));
  await sibling.keyboard.press("Escape");

  await openMenu(page.getByRole("button", { name: "用户菜单" }));
  await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();
  await expect(sibling).toHaveURL((url) => url.pathname === "/login");
});

test("prompts before discarding form edits on dialog close, navigation and reload", async ({
  page,
}) => {
  await signIn(page.request);
  await page.goto("/system/users");
  await waitForTableReady(page);
  await page.getByRole("button", { name: "新增用户", exact: true }).click();
  const formDialog = page.getByRole("dialog", { name: "新增用户" });
  const username = formDialog.locator("#user-create-username");
  await username.fill("unsubmitted");
  await page.keyboard.press("Escape");
  const dialogConfirm = page.getByRole("alertdialog");
  await expect(dialogConfirm).toContainText("未保存");
  await dialogConfirm.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(dialogConfirm).toBeHidden();
  await expect(username).toHaveValue("unsubmitted");
  await formDialog.getByRole("button", { name: "取消", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "放弃改动", exact: true })
    .click();
  await expect(formDialog).toBeHidden();

  await page.goto("/system/settings");
  const siteName = page.getByRole("textbox", { name: "站点名称" });
  await siteName.fill("待保存的品牌");
  const brandTab = page.getByRole("tab", { name: "品牌外观" });
  await brandTab.click();
  const routeConfirm = page.getByRole("alertdialog");
  await expect(routeConfirm).toContainText("未保存");
  await routeConfirm.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(routeConfirm).toBeHidden();
  await expect(siteName).toHaveValue("待保存的品牌");
  await brandTab.click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "放弃改动", exact: true })
    .click();
  await expect(brandTab).toHaveAttribute("aria-selected", "true");

  await page.goto("/account");
  await openMenu(page.getByRole("button", { name: "用户菜单" }));
  await page.keyboard.press("Escape");
  const profileName = page.locator("#profile-name");
  await profileName.click();
  await profileName.fill("待保存的姓名");
  const confirmation = page.waitForEvent("dialog");
  // Playwright's page.reload waits for a navigation even after its confirmation is dismissed.
  await page.evaluate(() => {
    window.setTimeout(() => window.location.reload(), 0);
  });
  const dialog = await confirmation;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await expect(profileName).toHaveValue("待保存的姓名");
});

test("finds a User in the command palette and clears the mobile drawer state on resize", async ({
  page,
}) => {
  await signIn(page.request);
  const connected = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/events/stream" && response.ok(),
  );
  await page.goto("/");
  await connected;
  const originalSize = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole("button", { name: "打开导航菜单" });
  const drawer = page.getByRole("dialog", { name: "侧边栏" });
  await expect(async () => {
    if (!(await drawer.isVisible())) await trigger.click();
    await expect(drawer).toBeVisible({ timeout: 500 });
  }).toPass();
  await page.setViewportSize(originalSize);
  await expect(drawer).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(drawer).toBeHidden();
  await page.setViewportSize(originalSize);

  const search = page.getByRole("button", { name: "快捷搜索菜单" });
  await search.click();
  const palette = page.getByRole("dialog", { name: "全局快捷搜索" });
  await expect(palette.getByRole("option", { name: "个人中心", exact: true })).toBeVisible();
  await palette.getByRole("option", { name: "切换为深色主题", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
  await search.click();
  await palette.getByRole("combobox").fill(adminCredentials.username);
  await palette
    .getByRole("option", { name: new RegExp(`@(?:${adminCredentials.username})`), exact: false })
    .click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/system/users" &&
      url.searchParams.get("keyword") === adminCredentials.username,
  );
  await expect(page.getByRole("navigation", { name: "面包屑导航" })).toContainText("系统管理");

  await page.goto("/missing-admin-page");
  await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  await page.getByRole("link", { name: "返回工作台" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/");
});

test("keeps selected Files until discarding the standalone upload is confirmed", async ({
  page,
}) => {
  await signIn(page.request);
  await page.goto("/system/files");
  await waitForTableReady(page);
  const launch = page.getByRole("button", { name: "上传文件", exact: true });
  await launch.click();
  const upload = page.getByRole("dialog", { name: "上传文件" });
  await upload.locator('input[type="file"]').setInputFiles({
    name: "未上传.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name\nExample\n"),
  });
  await page.keyboard.press("Escape");
  const uploadConfirm = page.getByRole("alertdialog");
  await expect(uploadConfirm).toContainText("未保存");
  await uploadConfirm.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(uploadConfirm).toBeHidden();
  await expect(upload.getByText("未上传.csv", { exact: true })).toBeVisible();

  await page.keyboard.press("Escape");
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "放弃改动", exact: true })
    .click();
  await expect(upload).toBeHidden();
  await expect(launch).toBeFocused();
});
