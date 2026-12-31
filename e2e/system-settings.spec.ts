import {
  type APIRequestContext,
  type BrowserContext,
  expect,
  type Page,
  test as base,
} from "@playwright/test";

import {
  confirmDiscard,
  createRunNamespace,
  E2E_CONFIG,
  E2E_ZH_CN,
  E2EAdminFixtures,
  loginViaUI,
  openMenu,
  selectAccountSection,
  selectTab,
} from "./helpers/fixtures";

const adminCredentials = {
  username: E2E_CONFIG.adminUsername,
  password: E2E_CONFIG.adminPassword,
};

async function signIn(request: APIRequestContext, credentials: typeof adminCredentials) {
  await expect(await request.post("/api/auth/sign-in", { data: credentials })).toBeOK();
}

const test = base.extend<{ settingsAdmin: APIRequestContext }>({
  settingsAdmin: async ({ request }, use) => {
    await signIn(request, adminCredentials);
    await use(request);
  },
});

async function restoreDefaults(request: APIRequestContext, group: string) {
  await expect(await request.post("/api/settings/" + group + "/reset", { data: {} })).toBeOK();
}

async function openSettings(page: Page, group = "general") {
  await page.goto("/system/settings?group=" + group);
  await expect(page.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
}

async function enableShowManaged(page: Page) {
  const toggle = page.getByRole("switch", { name: "显示系统设置托管项" });
  await expect(async () => {
    if ((await toggle.getAttribute("aria-checked")) !== "true") {
      await toggle.click();
    }
    await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 500 });
  }).toPass({ timeout: 15_000 });
}

async function signOut(page: Page) {
  await openMenu(page.getByRole("button", { name: "用户菜单", exact: true }));
  await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/login");
  await expect(page.getByRole("heading", { name: "管理后台登录", exact: true })).toBeVisible();
}

function documentRoot(html: string) {
  return html.match(/<html\b[^>]*>/u)?.[0];
}

async function timeZoneCookie(context: BrowserContext) {
  const cookie = (await context.cookies()).find(({ name }) => name === "admin-timezone");
  return cookie && decodeURIComponent(cookie.value);
}

test("系统设置从默认值初始化，站点名称跨页面即时生效并可恢复默认", async ({
  page,
  settingsAdmin,
}) => {
  const original = "Tenson";
  const siteName = "E2E 系统设置门户";
  await loginViaUI(page, adminCredentials);
  await openSettings(page);

  for (const [tab, count] of [
    ["基础设置", 3],
    ["安全策略", 8],
    ["数据留存", 11],
  ] as const) {
    await selectTab(page.getByRole("tab", { name: tab, exact: true }));
    const panel = page.getByRole("tabpanel", { name: tab });
    await expect(panel.locator('[data-slot="field"]')).toHaveCount(count);
    await expect(panel.getByRole("button", { name: "恢复本组默认" })).toBeDisabled();
  }
  await expect(page.getByRole("textbox", { name: "个人通知保留天数" })).toHaveValue("90");
  await expect(page.getByRole("textbox", { name: "通知投递记录保留天数" })).toHaveValue("30");

  try {
    await selectTab(page.getByRole("tab", { name: "基础设置", exact: true }));
    const name = page.getByRole("textbox", { name: "站点名称" });
    await expect(name).toHaveValue(original);
    await name.fill(siteName);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.locator('[data-slot="sidebar-header"]').getByText(siteName, { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveTitle("系统设置 - " + siteName);

    const publicSettingsRequests: string[] = [];
    const countPublicSettingsRequest = (request: { url: () => string }) => {
      const path = new URL(request.url()).pathname;
      if (path === "/api/public/settings") publicSettingsRequests.push(path);
    };
    page.on("request", countPublicSettingsRequest);
    try {
      const intent = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/me",
      );
      await page
        .getByRole("navigation", { name: "后台导航" })
        .getByRole("link", { name: "用户管理", exact: true })
        .hover();
      expect((await intent).ok()).toBe(true);
      expect(publicSettingsRequests).toEqual([]);
      await expect(page).toHaveTitle("系统设置 - " + siteName);
    } finally {
      page.off("request", countPublicSettingsRequest);
    }

    const desktopViewport = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    const currentPage = page
      .getByRole("banner")
      .getByRole("navigation", { name: "面包屑导航" })
      .getByRole("link", { name: "系统设置", exact: true });
    await expect(currentPage).toBeVisible();
    await expect(currentPage).toHaveAttribute("aria-current", "page");
    await expect(page).toHaveTitle("系统设置 - " + siteName);
    await expect(page.getByRole("navigation", { name: "后台导航" })).toBeHidden();
    await page.setViewportSize(desktopViewport);

    await signOut(page);
    await expect(
      page.getByText(siteName, { exact: true }).and(page.getByRole("paragraph")),
    ).toBeVisible();
    await expect(page).toHaveTitle("管理后台登录 - " + siteName);

    await loginViaUI(page, adminCredentials);
    await openSettings(page);
    await page.getByRole("button", { name: "恢复站点名称的默认值" }).click();
    await expect(name).toHaveValue(original);
    await expect(page.getByRole("button", { name: "恢复本组默认" })).toBeDisabled();
    await expect(
      page.locator('[data-slot="sidebar-header"]').getByText(original, { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveTitle("系统设置 - " + original);
    await signOut(page);
    await expect(page.getByRole("img", { name: original, exact: true })).toBeVisible();
    await expect(page).toHaveTitle("管理后台登录 - " + original);
  } finally {
    await restoreDefaults(settingsAdmin, "general");
  }
});

test("品牌外观保存后立即生效，登录首屏直接输出品牌设置", async ({
  page,
  browser,
  baseURL,
  settingsAdmin,
}) => {
  await loginViaUI(page, adminCredentials);
  await openSettings(page, "branding");
  try {
    await page.getByRole("textbox", { name: "站点 Logo", exact: true }).fill("/favicon.svg?logo");
    await page
      .getByRole("textbox", { name: "浏览器标签图标", exact: true })
      .fill("/favicon.svg?brand");
    await page.getByRole("textbox", { name: "登录页副标题", exact: true }).fill("欢迎使用品牌门户");
    await page
      .getByRole("textbox", { name: "登录背景图片", exact: true })
      .fill("/favicon.svg?backdrop");
    await page.getByRole("textbox", { name: "页脚版权", exact: true }).fill("© 品牌门户");
    await page
      .getByRole("radiogroup", { name: "主题主色" })
      .getByRole("radio", { name: "蓝色", exact: true })
      .click();
    await page
      .getByRole("radiogroup", { name: "圆角预设" })
      .getByRole("radio", { name: "圆润", exact: true })
      .click();
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-brand-primary", "blue");
    await expect(page.locator("html")).toHaveAttribute("data-brand-radius", "rounded");
    await expect(page.locator('[data-slot="sidebar-header"] img')).toHaveAttribute(
      "src",
      "/favicon.svg?logo",
    );
    await expect(page.locator("link[rel=icon]")).toHaveAttribute("href", "/favicon.svg?brand");
    await expect(page.locator("footer")).toHaveText("© 品牌门户");
    await expect
      .poll(() =>
        page
          .locator("html")
          .evaluate((element) => getComputedStyle(element).getPropertyValue("--radius").trim()),
      )
      .toBe("0.75rem");

    const anonymous = await browser.newContext({ baseURL, javaScriptEnabled: false, ...E2E_ZH_CN });
    try {
      const login = await anonymous.newPage();
      await login.goto("/login");
      await expect(login.locator("html")).toHaveAttribute("data-brand-primary", "blue");
      await expect(login.locator("img[src='/favicon.svg?backdrop']")).toBeVisible();
      await expect(login.getByText("欢迎使用品牌门户")).toBeVisible();
      await expect(login.locator("footer")).toHaveText("© 品牌门户");
      await expect(login.locator("link[rel=icon]")).toHaveAttribute("href", "/favicon.svg?brand");
      await expect(login.locator("iframe[src*='challenges.cloudflare.com']")).toHaveCount(0);
    } finally {
      await anonymous.close();
    }
  } finally {
    await restoreDefaults(settingsAdmin, "branding");
  }
});

test("更新密码最小长度后表单使用新阈值，既有密码仍可登录", async ({
  page,
  browser,
  baseURL,
  settingsAdmin,
}) => {
  const namespace = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(namespace, baseURL);
  const userContext = await browser.newContext({ ...E2E_ZH_CN, baseURL });
  const minimum = 24;
  const credentials = { username: namespace.userAUsername, password: namespace.userPassword };

  try {
    await fixtures.provisionUser({
      ...credentials,
      name: namespace.userAName,
      email: namespace.userAEmail,
    });
    await loginViaUI(page, adminCredentials);
    await openSettings(page, "security");
    const limit = page.getByRole("textbox", { name: "用户密码最小长度", exact: true });
    await limit.fill(String(minimum));
    await limit.press("Tab");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("tabpanel").getByText("已修改", { exact: true })).toBeVisible();

    await page.getByRole("link", { name: "用户管理", exact: true }).click();
    await page.getByRole("button", { name: "新增用户", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "新增用户" }).getByLabel("初始密码（至少 24 位）"),
    ).toBeVisible();

    const userPage = await userContext.newPage();
    await loginViaUI(userPage, credentials);
    await userPage.goto("/account");
    await selectAccountSection(userPage, "账户安全");
    await expect(userPage.getByText("至少 24 个字符，包含字母和数字。")).toBeVisible();
    const tooShort = "A1" + "x".repeat(minimum - 3);
    await userPage.getByLabel(/^当前密码/u).fill(credentials.password);
    await userPage.getByLabel(/^新密码/u).fill(tooShort);
    await userPage.getByLabel(/^确认新密码/u).fill(tooShort);
    await userPage.getByRole("button", { name: "修改密码", exact: true }).click();
    await expect(userPage.getByText("新密码至少需要 24 个字符")).toBeVisible();
    await userPage.getByLabel(/^新密码/u).fill(tooShort + "x");
    await userPage.getByLabel(/^新密码/u).press("Tab");
    await expect(userPage.getByText("新密码至少需要 24 个字符")).toBeHidden();
  } finally {
    await userContext.close();
    try {
      await restoreDefaults(settingsAdmin, "security");
      await fixtures.cleanup();
    } finally {
      await fixtures.dispose();
    }
  }
});

test("更新全局地区偏好后匿名首帧与设备时区同步，新会话保留个人显式偏好", async ({
  page,
  browser,
  baseURL,
  settingsAdmin,
}) => {
  const namespace = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(namespace, baseURL);
  const browserPreferences = { baseURL, locale: "fr-FR", timezoneId: "America/New_York" };
  const anonymous = await browser.newContext(browserPreferences);
  const freshSession = await browser.newContext({
    ...browserPreferences,
    javaScriptEnabled: false,
  });
  const personal = await browser.newContext(browserPreferences);
  const credentials = { username: namespace.userAUsername, password: namespace.userPassword };
  const freshCredentials = { username: namespace.userBUsername, password: namespace.userPassword };
  const globalTimeZone = "Europe/Paris";

  try {
    await fixtures.provisionUser({
      ...credentials,
      name: namespace.userAName,
      email: namespace.userAEmail,
    });
    await fixtures.provisionUser({
      ...freshCredentials,
      name: namespace.userBName,
      email: namespace.userBEmail,
    });
    await signIn(personal.request, credentials);
    await expect(
      await personal.request.patch("/api/me/preferences", {
        data: { locale: "en-US", timezone: "Asia/Tokyo" },
      }),
    ).toBeOK();
    const personalPage = await personal.newPage();
    await personalPage.goto("/account");
    await expect(personalPage.locator("html")).toHaveAttribute("lang", "en-US");
    await expect(personalPage.locator("html")).toHaveAttribute("data-timezone", "Asia/Tokyo");

    await loginViaUI(page, adminCredentials);
    await openSettings(page);
    await page.getByRole("combobox", { name: "全局默认语言" }).click();
    await page.getByRole("option", { name: "日语", exact: true }).click();
    const zone = page.getByRole("combobox", { name: "全局默认时区" });
    await zone.fill(globalTimeZone);
    await page.getByRole("option", { name: globalTimeZone, exact: true }).click();
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("tabpanel").getByText("已修改", { exact: true })).toHaveCount(2);

    expect(await anonymous.cookies()).toEqual([]);
    const anonymousPage = await anonymous.newPage();
    const preferenceWrites: string[] = [];
    anonymousPage.on("request", (request) => {
      if (
        request.method() === "PATCH" &&
        new URL(request.url()).pathname === "/api/me/preferences"
      ) {
        preferenceWrites.push(request.url());
      }
    });
    const firstVisit = (await anonymousPage.goto("/login", { waitUntil: "domcontentloaded" }))!;
    expect(firstVisit.ok()).toBe(true);
    const firstRoot = documentRoot(await firstVisit.text());
    expect(firstRoot).toContain('lang="ja-JP"');
    expect(firstRoot).toContain('data-timezone="Europe/Paris"');
    await expect(anonymousPage.locator("html")).toHaveAttribute(
      "data-timezone",
      "America/New_York",
    );
    await expect.poll(() => timeZoneCookie(anonymous)).toBe("browser:America/New_York");
    expect(preferenceWrites).toEqual([]);

    await signIn(anonymous.request, credentials);
    const signedInVisit = (await anonymousPage.goto("/account", {
      waitUntil: "domcontentloaded",
    }))!;
    const signedInRoot = documentRoot(await signedInVisit.text());
    expect(signedInRoot).toContain('lang="en-US"');
    expect(signedInRoot).toContain('data-timezone="Asia/Tokyo"');

    await signIn(freshSession.request, freshCredentials);
    const freshPage = await freshSession.newPage();
    await freshPage.goto("/account");
    await expect(freshPage.locator("html")).toHaveAttribute("lang", "ja-JP");
    await expect(freshPage.locator("html")).toHaveAttribute("data-timezone", globalTimeZone);

    const personalReload = (await personalPage.reload({ waitUntil: "domcontentloaded" }))!;
    const personalRoot = documentRoot(await personalReload.text());
    expect(personalRoot).toContain('lang="en-US"');
    expect(personalRoot).toContain('data-timezone="Asia/Tokyo"');

    await page.getByRole("button", { name: "恢复本组默认", exact: true }).click();
    const confirm = page.getByRole("alertdialog", { name: "恢复本组默认？" });
    await confirm.getByRole("button", { name: "确认恢复", exact: true }).click();
    await expect(page.getByRole("button", { name: "恢复本组默认" })).toBeDisabled();
  } finally {
    await Promise.all([anonymous.close(), freshSession.close(), personal.close()]);
    try {
      await restoreDefaults(settingsAdmin, "general");
      await fixtures.cleanup();
    } finally {
      await fixtures.dispose();
    }
  }
});

test("参数管理标注受管键并阻止越界、改名占用和删除", async ({ page, settingsAdmin }) => {
  const managedKey = "sys.user.initPasswordMinLength";
  const customKey = "e2e.setting." + createRunNamespace().suffix;
  const managed = await settingsAdmin.post("/api/configs", {
    data: { configKey: managedKey, name: "密码最小长度", configValue: "12", isBuiltin: false },
  });
  expect(managed.status()).toBe(201);
  const { id: managedId, isBuiltin } = (await managed.json()) as { id: number; isBuiltin: boolean };
  expect(isBuiltin).toBe(true);

  try {
    const custom = await settingsAdmin.post("/api/configs", {
      data: {
        configKey: customKey,
        name: "E2E 自定义参数",
        configValue: "value",
        isBuiltin: false,
      },
    });
    expect(custom.status()).toBe(201);
    const { id: customId } = (await custom.json()) as { id: number };

    try {
      await loginViaUI(page, adminCredentials);
      await page.goto("/system/configs");
      await expect(page).toHaveURL(/\/system\/settings\?group=configs/);
      await enableShowManaged(page);
      const managedRow = page.getByRole("row").filter({ hasText: managedKey });
      await expect(managedRow.getByText("受系统设置托管", { exact: true })).toBeVisible();
      const settingsLink = managedRow.getByRole("link", { name: "前往设置", exact: true });
      await expect(settingsLink).toHaveAttribute("href", "/system/settings?group=security");
      await settingsLink.click();
      await expect(page.getByRole("tab", { name: "安全策略" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await page.goto("/system/configs");
      await enableShowManaged(page);

      await managedRow.getByRole("button", { name: `编辑 ${managedKey}`, exact: true }).click();
      const edit = page.getByRole("dialog", { name: "编辑系统参数" });
      await expect(edit.getByRole("textbox", { name: "参数键" })).toBeDisabled();
      await edit.getByRole("textbox", { name: "参数值" }).fill("65");
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/configs/" + managedId &&
          response.request().method() === "PATCH",
      );
      await edit.getByRole("button", { name: "保存", exact: true }).click();
      expect((await saved).status()).toBe(400);
      await expect(page.getByText("设置值不符合键 " + managedKey + " 的要求")).toBeVisible();
      const discardEdit = async () => {
        await page.keyboard.press("Escape");
        await confirmDiscard(page);
        await expect(edit).toBeHidden();
      };
      await discardEdit();

      const customRow = page.getByRole("row").filter({ hasText: customKey });
      await customRow.getByRole("button", { name: `编辑 ${customKey}`, exact: true }).click();
      await edit.getByRole("textbox", { name: "参数键" }).fill("sys.i18n.defaultLocale");
      const renamed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/configs/" + customId &&
          response.request().method() === "PATCH",
      );
      await edit.getByRole("button", { name: "保存", exact: true }).click();
      expect((await renamed).status()).toBe(409);
      await expect(page.getByText("系统参数键「sys.i18n.defaultLocale」已存在")).toBeVisible();
      await discardEdit();

      await openMenu(managedRow.getByRole("button", { name: `${managedKey} 的操作`, exact: true }));
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toBeDisabled();
      expect((await settingsAdmin.delete("/api/configs/" + managedId)).status()).toBe(409);
    } finally {
      await expect(await settingsAdmin.delete("/api/configs/" + customId)).toBeOK();
    }
  } finally {
    await restoreDefaults(settingsAdmin, "security");
  }
});

test("通过参数管理创建和编辑站点名称后立即更新当前页面", async ({ page, settingsAdmin }) => {
  const configKey = "sys.name";
  const createdName = "E2E 参数门户";
  const updatedName = "E2E 参数门户更新";
  await restoreDefaults(settingsAdmin, "general");

  try {
    await loginViaUI(page, adminCredentials);
    const configsLoaded = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/configs" &&
        response.request().method() === "GET",
    );
    await page.goto("/system/configs");
    expect((await configsLoaded).status()).toBe(200);
    await page.getByRole("button", { name: "新增参数", exact: true }).click();

    const create = page.getByRole("dialog", { name: "新增系统参数" });
    await create.getByRole("textbox", { name: "参数键" }).fill(configKey);
    await create.getByRole("textbox", { name: "参数名称" }).fill("E2E 站点名称");
    await create.getByRole("textbox", { name: "参数值" }).fill(createdName);
    await create.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.locator('[data-slot="sidebar-header"]').getByText(createdName, { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveTitle("系统设置 - " + createdName);

    await enableShowManaged(page);
    const row = page.getByRole("row").filter({ hasText: configKey });
    await row.getByRole("button", { name: `编辑 ${configKey}`, exact: true }).click();
    const edit = page.getByRole("dialog", { name: "编辑系统参数" });
    await edit.getByRole("textbox", { name: "参数值" }).fill(updatedName);
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.locator('[data-slot="sidebar-header"]').getByText(updatedName, { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveTitle("系统设置 - " + updatedName);
  } finally {
    await restoreDefaults(settingsAdmin, "general");
  }
});

test("编辑敏感自定义参数时可显式清空，留空编辑保留原值", async ({ page, settingsAdmin }) => {
  const configKey = "e2e.secret." + createRunNamespace().suffix;
  const created = await settingsAdmin.post("/api/configs", {
    data: { configKey, name: "E2E 敏感参数", configValue: "E2E fixture" },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: number };

  try {
    await loginViaUI(page, adminCredentials);
    await page.goto("/system/configs");
    const row = page.getByRole("row").filter({ hasText: configKey });
    const edit = page.getByRole("dialog", { name: "编辑系统参数" });
    const configPath = "/api/configs/" + id;
    const savedRequest = async () => {
      const list = await settingsAdmin.get("/api/logs/audit", {
        params: { action: "system:config:update", keyword: configPath },
      });
      expect(list.ok()).toBe(true);
      const { items } = (await list.json()) as { items: Array<{ id: number; path: string }> };
      const latest = items.find(({ path }) => path === configPath);
      expect(latest).toBeDefined();
      const detail = await settingsAdmin.get("/api/logs/audit/" + latest?.id);
      expect(detail.ok()).toBe(true);
      const { payload } = (await detail.json()) as { payload: { request: unknown } };
      return payload.request;
    };
    const save = () =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === configPath &&
          response.request().method() === "PATCH",
      );

    await row.getByRole("button", { name: `编辑 ${configKey}`, exact: true }).click();
    await expect(edit.getByLabel("参数值", { exact: true })).toHaveValue("");
    await edit.getByRole("textbox", { name: "参数名称" }).fill("E2E 敏感参数重新命名");
    const retain = save();
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    const retained = await retain;
    expect(retained.status()).toBe(200);
    const retainedRequest = await savedRequest();
    expect(retainedRequest).toMatchObject({ name: "E2E 敏感参数重新命名" });
    expect(retainedRequest).not.toHaveProperty("configValue");
    await expect(edit).toBeHidden();

    await row.getByRole("button", { name: `编辑 ${configKey}`, exact: true }).click();
    const clear = edit.getByRole("checkbox", { name: "清空参数值" });
    await clear.click();
    await expect(clear).toBeChecked();
    await expect(edit.getByLabel("参数值", { exact: true })).toBeDisabled();
    const clearing = save();
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    const cleared = await clearing;
    expect(cleared.status()).toBe(200);
    expect(await savedRequest()).toHaveProperty("configValue", "[REDACTED]");
    await expect(edit).toBeHidden();
    await expect(row.getByText("敏感值已隐藏", { exact: true })).toBeVisible();
  } finally {
    await expect(await settingsAdmin.delete("/api/configs/" + id)).toBeOK();
  }
});
