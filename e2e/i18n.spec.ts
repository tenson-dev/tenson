import { type APIRequestContext, expect, type Page, test as base } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2EAdminFixtures,
  loginViaUI,
  openMenu,
  selectTab,
  type RunNamespace,
} from "./helpers/fixtures";

const preferencesPath = "/api/me/preferences";
const defaultSiteName = "TanStack Admin";

const test = base.extend<{
  users: { fixtures: E2EAdminFixtures; namespace: RunNamespace };
}>({
  users: async ({ baseURL }, use) => {
    const namespace = createRunNamespace();
    const fixtures = await E2EAdminFixtures.create(namespace, baseURL);
    try {
      await use({ fixtures, namespace });
    } finally {
      try {
        await fixtures.cleanup();
      } finally {
        await fixtures.dispose();
      }
    }
  },
});

test.describe.configure({ timeout: 60_000 });

async function signIn(request: APIRequestContext, data: { username: string; password: string }) {
  await expect(await request.post("/api/auth/sign-in", { data })).toBeOK();
}

async function firstFrame(
  page: Page,
  path: string,
  locale: string,
  title: string,
  timezone?: string,
) {
  const response = await page.goto(path, { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);
  const html = await response!.text();
  const root = html.match(/<html\b[^>]*>/u)?.[0];
  expect(root).toContain(`lang="${locale}"`);
  if (timezone) expect(root).toContain(`data-timezone="${timezone}"`);
  expect(html).toContain(`<title>${title} - ${defaultSiteName}</title>`);
  expect(html).toContain(`>${title}</h1>`);
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
}

async function chooseHeaderLanguage(
  page: Page,
  labels: { menu: string; language: string; option: string; locale: string },
) {
  await openMenu(page.getByRole("button", { name: labels.menu, exact: true }));
  const languageMenu = page
    .getByRole("menuitem")
    .filter({ has: page.getByText(labels.language, { exact: true }) });
  await languageMenu.press("ArrowRight");
  const option = page.getByRole("menuitemradio", { name: labels.option, exact: true });
  await expect(option).toBeVisible();
  const [saved] = await Promise.all([waitForPreferencesWrite(page), option.press("Enter")]);
  expect(saved.status()).toBe(200);
  await expect(page.locator("html")).toHaveAttribute("lang", labels.locale);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

function waitForPreferencesWrite(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === preferencesPath &&
      response.request().method() === "PATCH",
  );
}

async function selectPreferences(
  page: Page,
  labels: {
    tab: string;
    language?: string;
    timezone: string;
    save: string;
    customTimezone?: boolean;
  },
) {
  await selectTab(page.getByRole("tab", { name: labels.tab, exact: true }));
  if (labels.language) {
    await page.locator("#preferences-locale").click();
    await page.getByRole("option", { name: labels.language, exact: true }).click();
  }
  const timezone = page.locator("#preferences-timezone");
  await timezone.fill(labels.timezone);
  if (labels.customTimezone) {
    await timezone.press("Enter");
  } else {
    await page.getByRole("option", { name: labels.timezone, exact: true }).click();
  }
  await page.getByRole("button", { name: labels.save, exact: true }).click();
}

test.describe("匿名首帧", () => {
  test.use({ locale: "ja-JP", timezoneId: "America/New_York" });

  test("登录页以浏览器语言 SSR，并在三语之间原地切换", async ({ page }) => {
    const hydrationErrors: string[] = [];
    page.on("console", (message) => {
      if (["warning", "error"].includes(message.type()) && /hydrat/iu.test(message.text())) {
        hydrationErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => {
      if (/hydrat/iu.test(error.message)) hydrationErrors.push(error.message);
    });

    await firstFrame(page, "/login", "ja-JP", "管理画面にログイン");
    await page.evaluate(() => Reflect.set(window, "i18nSmokeDocument", true));

    for (const [trigger, option, locale, title] of [
      ["言語", "简体中文", "zh-CN", "管理后台登录"],
      ["语言", "English", "en-US", "Sign in to Admin"],
    ] as const) {
      await openMenu(page.getByRole("button", { name: trigger, exact: true }));
      await page.getByRole("menuitemradio", { name: option, exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      expect(await page.evaluate(() => Reflect.get(window, "i18nSmokeDocument"))).toBe(true);
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await expect(page).toHaveTitle(`${title} - ${defaultSiteName}`);
    }

    const refreshed = await page.reload({ waitUntil: "domcontentloaded" });
    const refreshedHtml = await refreshed!.text();
    expect(await page.evaluate(() => Reflect.get(window, "i18nSmokeDocument"))).toBeUndefined();
    expect(refreshedHtml).toMatch(/<html\b[^>]* lang="en-US"/u);
    expect(refreshedHtml).toContain(`<title>Sign in to Admin - ${defaultSiteName}</title>`);
    expect(refreshedHtml).toContain(">Sign in to Admin</h1>");
    await expect(page.getByRole("heading", { name: "Sign in to Admin" })).toBeVisible();
    await openMenu(page.getByRole("button", { name: "Language", exact: true }));
    expect(hydrationErrors).toEqual([]);
  });
});

test("账户偏好即时生效，刷新和另一浏览器重新登录均用已保存偏好渲染首帧", async ({
  page,
  browser,
  users: { fixtures, namespace },
}) => {
  const credentials = { username: namespace.userAUsername, password: namespace.userPassword };
  await fixtures.provisionUser({
    ...credentials,
    name: namespace.userAName,
    email: namespace.userAEmail,
  });
  await loginViaUI(page, credentials);

  await chooseHeaderLanguage(page, {
    menu: "用户菜单",
    language: "语言",
    option: "English",
    locale: "en-US",
  });

  await page.goto("/account", { waitUntil: "domcontentloaded" });
  await test.step("Time Zone 下拉对齐输入框并支持滚动", async () => {
    await selectTab(page.getByRole("tab", { name: "Preferences", exact: true }));
    await page.getByRole("button", { name: "Show options", exact: true }).click();
    const timezoneList = page.getByRole("listbox");
    await expect(timezoneList.getByRole("option").first()).toHaveText("UTC");
    await timezoneList.getByRole("option", { name: "UTC", exact: true }).hover();
    const timezoneInput = page.locator("#preferences-timezone");
    const inputGroup = page.locator('[data-slot="input-group"]').filter({ has: timezoneInput });
    const popup = page.locator('[data-slot="combobox-content"]');
    await expect
      .poll(async () => {
        const [inputBounds, popupBounds] = await Promise.all([
          inputGroup.boundingBox(),
          popup.boundingBox(),
        ]);
        return Math.max(
          Math.abs(inputBounds!.x - popupBounds!.x),
          Math.abs(inputBounds!.width - popupBounds!.width),
        );
      })
      .toBeLessThanOrEqual(1);
    const readScrollTop = () => timezoneList.evaluate((element) => element.scrollTop);
    const initialScrollTop = await readScrollTop();
    await page.mouse.wheel(0, 460);
    await expect.poll(readScrollTop).toBeGreaterThan(initialScrollTop);
    await page.locator("#preferences-timezone").press("Escape");
  });
  const preferencesSaved = waitForPreferencesWrite(page);
  await selectPreferences(page, {
    tab: "Preferences",
    language: "日本語",
    timezone: "Asia/Kolkata",
    customTimezone: true,
    save: "Save preferences",
  });
  expect((await preferencesSaved).status()).toBe(200);
  await expect(page.locator("html")).toHaveAttribute("lang", "ja-JP");
  await expect(page.locator("html")).toHaveAttribute("data-timezone", "Asia/Kolkata");
  await firstFrame(page, "/account", "ja-JP", "プロフィールと設定", "Asia/Kolkata");

  const secondBrowser = await browser.newContext({
    baseURL: E2E_CONFIG.baseURL,
    ignoreHTTPSErrors: true,
    locale: "en-US",
    timezoneId: "America/New_York",
  });
  try {
    await signIn(secondBrowser.request, credentials);
    const cookies = await secondBrowser.cookies();
    expect(cookies.some(({ name }) => ["admin-locale", "admin-timezone"].includes(name))).toBe(
      false,
    );
    const secondPage = await secondBrowser.newPage();
    await firstFrame(secondPage, "/account", "ja-JP", "プロフィールと設定", "Asia/Kolkata");
    await selectTab(secondPage.getByRole("tab", { name: "表示設定", exact: true }));
    const timezone = secondPage.locator("#preferences-timezone");
    const restore = secondPage.getByRole("button", { name: "自動に戻す", exact: true });
    await expect(timezone).toHaveValue("Asia/Kolkata");
    await restore.click();
    await expect(timezone).toHaveAttribute("placeholder", /UTC-0[45]:00（自動）$/u);
    await expect(restore).toBeHidden();
    await expect(secondPage.locator("html")).toHaveAttribute("data-timezone", "Asia/Kolkata");

    const restored = waitForPreferencesWrite(secondPage);
    await secondPage.getByRole("button", { name: "表示設定を保存", exact: true }).click();
    const response = await restored;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ timezone: null });
    await expect(secondPage.locator("html")).toHaveAttribute("data-timezone", "America/New_York");
  } finally {
    await secondBrowser.close();
  }
});

test("顶栏切换 Locale 时更新时区文案并保留未保存的选择", async ({
  page,
  users: { fixtures, namespace },
}) => {
  const credentials = { username: namespace.userAUsername, password: namespace.userPassword };
  await fixtures.provisionUser({
    ...credentials,
    name: namespace.userAName,
    email: namespace.userAEmail,
  });
  await loginViaUI(page, credentials);
  await page.goto("/account", { waitUntil: "domcontentloaded" });
  await selectTab(page.getByRole("tab", { name: "偏好设置", exact: true }));

  const timezone = page.locator("#preferences-timezone");
  await expect(timezone).toHaveAttribute("placeholder", "中国标准时间 · UTC+08:00（自动）");
  await expect(page.getByRole("button", { name: "恢复自动", exact: true })).toBeHidden();
  await chooseHeaderLanguage(page, {
    menu: "用户菜单",
    language: "语言",
    option: "English",
    locale: "en-US",
  });
  await expect(timezone).toHaveAttribute(
    "placeholder",
    "China Standard Time · UTC+08:00 (automatic)",
  );
  await chooseHeaderLanguage(page, {
    menu: "User menu",
    language: "Language",
    option: "日本語",
    locale: "ja-JP",
  });
  await expect(timezone).toHaveAttribute("placeholder", "中国標準時 · UTC+08:00（自動）");

  await timezone.fill("Asia/Shanghai");
  await page.getByRole("option", { name: "Asia/Shanghai", exact: true }).click();
  await chooseHeaderLanguage(page, {
    menu: "ユーザーメニュー",
    language: "言語",
    option: "简体中文",
    locale: "zh-CN",
  });
  await expect(timezone).toHaveValue("Asia/Shanghai");
  await expect(page.locator("#preferences-locale")).toHaveText("简体中文");
  await expect(page.getByRole("button", { name: "恢复自动", exact: true })).toBeVisible();

  const saved = waitForPreferencesWrite(page);
  await page.getByRole("button", { name: "保存偏好设置", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ locale: "zh-CN", timezone: "Asia/Shanghai" });
});

test("模拟登录沿用操作者的偏好，请求使用同一语言和时区，更新仅保存到 Cookie", async ({
  page,
  request,
  users: { fixtures, namespace },
}) => {
  const credentials = { username: namespace.userAUsername, password: namespace.userPassword };
  const target = await fixtures.provisionUser({
    ...credentials,
    name: namespace.userAName,
    email: namespace.userAEmail,
  });
  await signIn(request, credentials);
  const targetPreferences = { locale: "ja-JP", timezone: "Asia/Tokyo" };
  await expect(await request.patch(preferencesPath, { data: targetPreferences })).toBeOK();

  await signIn(page.request, {
    username: E2E_CONFIG.adminUsername,
    password: E2E_CONFIG.adminPassword,
  });
  await page.context().addCookies([
    { name: "admin-locale", value: "en-US", url: E2E_CONFIG.baseURL },
    { name: "admin-timezone", value: "America%2FNew_York", url: E2E_CONFIG.baseURL },
  ]);
  await firstFrame(page, "/account", "en-US", "Personal center", "America/New_York");
  await expect(await page.request.post(`/api/users/${target.id}/impersonate`)).toBeOK();

  try {
    await firstFrame(page, "/account", "en-US", "Personal center", "America/New_York");
    await expect(page.getByText("Preference changes apply to this browser.")).toBeVisible();
    const devices = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/me/sessions",
    );
    await selectTab(page.getByRole("tab", { name: "Signed-in devices", exact: true }));
    const localized = await devices;
    expect(localized.headers()["content-language"]).toBe("en-US");
    expect(localized.request().headers()["x-timezone"]).toBe("America/New_York");
    const blocked = await page.request.patch(preferencesPath, {
      data: { locale: "zh-CN", timezone: "UTC" },
    });
    expect(blocked.status()).toBe(403);

    let preferenceWrites = 0;
    page.on("request", (sent) => {
      if (sent.method() === "PATCH" && new URL(sent.url()).pathname === preferencesPath) {
        preferenceWrites++;
      }
    });
    await selectPreferences(page, {
      tab: "Preferences",
      language: "简体中文",
      timezone: "UTC",
      save: "Save preferences",
    });
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.locator("html")).toHaveAttribute("data-timezone", "UTC");
    expect(await page.context().cookies()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "admin-locale", value: "zh-CN" }),
        expect.objectContaining({ name: "admin-timezone", value: "UTC" }),
      ]),
    );
    expect(preferenceWrites).toBe(0);
    const persisted = await request.get("/api/me");
    await expect(persisted).toBeOK();
    expect(await persisted.json()).toMatchObject(targetPreferences);
  } finally {
    await expect(await page.request.post("/api/sessions/stop-impersonating")).toBeOK();
  }
});

test("字典与错误随语种更新，UTC 时间戳与自然日筛选使用相同边界", async ({
  page,
  request,
  users: { fixtures, namespace },
}) => {
  await signIn(request, { username: E2E_CONFIG.adminUsername, password: E2E_CONFIG.adminPassword });
  const role = await request.post("/api/roles", {
    data: {
      code: namespace.roleCode,
      name: namespace.roleName,
      dataScope: "DEPT",
      permissionCodes: ["system:user:list", "system:dict:list", "system:dept:list"],
    },
  });
  expect(role.status()).toBe(201);
  const createdRole = (await role.json()) as { id: number; code: string };
  fixtures.trackRole(createdRole);
  const credentials = { username: namespace.userAUsername, password: namespace.userPassword };
  const user = await fixtures.provisionUser({
    ...credentials,
    name: namespace.userAName,
    email: namespace.userAEmail,
    roleIds: [createdRole.id],
  });
  await loginViaUI(page, credentials);
  await page.goto(`/system/users?keyword=${credentials.username}`);
  const row = page.getByRole("row").filter({ hasText: credentials.username });
  await expect(row.getByText("正常", { exact: true })).toBeVisible();

  const dictionaryRequests: string[] = [];
  page.on("request", (sent) => {
    const path = new URL(sent.url()).pathname;
    if (path.startsWith("/api/dictionaries/by-code/")) dictionaryRequests.push(path);
  });
  await chooseHeaderLanguage(page, {
    menu: "用户菜单",
    language: "语言",
    option: "English",
    locale: "en-US",
  });
  await expect(row.getByText("Active", { exact: true })).toBeVisible();
  const invalid = await page.request.patch(preferencesPath, {
    headers: { "accept-language": "en-US" },
    data: { timezone: "Invalid/TimeZone" },
  });
  expect(invalid.status()).toBe(400);
  expect(invalid.headers()["content-language"]).toBe("en-US");
  expect((await invalid.json()).message).toContain("Select a valid IANA time zone.");

  await chooseHeaderLanguage(page, {
    menu: "User menu",
    language: "Language",
    option: "日本語",
    locale: "ja-JP",
  });
  await expect(row.getByText("有効", { exact: true })).toBeVisible();
  const missing = await page.request.get("/api/dictionaries/900000000/items", {
    headers: { "accept-language": "ja-JP" },
  });
  expect(missing.status()).toBe(404);
  expect(missing.headers()["content-language"]).toBe("ja-JP");
  expect(await missing.json()).toMatchObject({ message: "辞書が見つかりません。" });
  expect(dictionaryRequests).toEqual([]);

  await chooseHeaderLanguage(page, {
    menu: "ユーザーメニュー",
    language: "言語",
    option: "English",
    locale: "en-US",
  });
  await page.goto("/account", { waitUntil: "domcontentloaded" });
  const timezoneSaved = waitForPreferencesWrite(page);
  await selectPreferences(page, { tab: "Preferences", timezone: "UTC", save: "Save preferences" });
  const saved = await timezoneSaved;
  expect(saved.status()).toBe(200);
  expect(await saved.json()).toMatchObject({ timezone: "UTC" });
  await expect(page.locator("html")).toHaveAttribute("data-timezone", "UTC");
  expect(await page.context().cookies()).toContainEqual(
    expect.objectContaining({ name: "admin-timezone", value: "UTC" }),
  );
  await firstFrame(page, `/system/users?keyword=${credentials.username}`, "en-US", "Users", "UTC");
  await expect(page.locator("html")).toHaveAttribute("data-timezone", "UTC");

  const createdAt = new Date(user.createdAt);
  const timeOptions = { hour: "numeric", minute: "2-digit", second: "2-digit" } as const;
  for (const timezone of ["UTC", "Asia/Shanghai"]) {
    const displayed = new Intl.DateTimeFormat("en-US", { ...timeOptions, timeZone: timezone })
      .format(createdAt)
      .replace(/\s/u, " ");
    await expect(row.getByText(displayed)).toHaveCount(timezone === "UTC" ? 1 : 0);
  }

  const range = page.getByRole("button", { name: "Choose date", exact: true });
  const lastWeek = page.getByRole("button", { name: "Last 7 days", exact: true });
  // The picker captures the current day when opened, which may straddle UTC midnight.
  const beforeOpen = await page.evaluate(() => new Date().toISOString().slice(0, 10));
  await expect(async () => {
    if (!(await lastWeek.isVisible())) await range.click();
    await expect(lastWeek).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
  const afterOpen = await page.evaluate(() => new Date().toISOString().slice(0, 10));
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/users" && url.searchParams.has("startAt");
  });
  await lastWeek.click();

  const response = await filtered;
  expect(response.ok()).toBe(true);
  const params = new URL(response.url()).searchParams;
  const expectedRanges = [beforeOpen, afterOpen].map((day) => {
    const start = new Date(`${day}T00:00:00.000Z`);
    start.setUTCDate(start.getUTCDate() - 6);
    const endBefore = new Date(start);
    endBefore.setUTCDate(start.getUTCDate() + 7);
    return [start.toISOString(), endBefore.toISOString()];
  });
  expect(expectedRanges).toContainEqual([params.get("startAt"), params.get("endBefore")]);
  expect((await response.json()).items).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: user.id })]),
  );
  await expect(row).toBeVisible();
});
