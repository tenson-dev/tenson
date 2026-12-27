import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2EAdminFixtures,
  waitForTableReady,
} from "./helpers/fixtures";

const usersPath = "/system/users";
const storagePrefix = "tenson:table-view:";
const superAdmin = { username: E2E_CONFIG.adminUsername, password: E2E_CONFIG.adminPassword };
const defaultHeaders = [
  "用户名",
  "姓名",
  "脱敏手机号",
  "所属部门",
  "角色",
  "状态",
  "创建时间",
  "操作",
];

function mainTable(page: Page) {
  return page.getByRole("main").getByRole("table");
}

function viewOptionsButton(page: Page) {
  return page.getByRole("button", { name: "视图设置", exact: true });
}

async function openViewOptions(page: Page) {
  const options = page.getByRole("dialog", { name: "视图设置", exact: true });
  // The trigger is visible in the server-rendered HTML before it can open the popover.
  await expect(async () => {
    if (!(await options.isVisible())) await viewOptionsButton(page).click();
    await expect(options.getByRole("radiogroup", { name: "行密度" })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 7000 });
  return options;
}

function densityOption(options: Locator, density: string) {
  return options.getByRole("radio", { name: density, exact: true });
}

function observePageErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || /hydrat|server.rendered/i.test(message.text())) {
      errors.push(message.location().url + " " + message.text());
    }
  });
  return errors;
}

async function signIn(page: Page, credentials = superAdmin) {
  const response = await page.request.post("/api/auth/sign-in", { data: credentials });
  await expect(response).toBeOK();
}

async function signOut(page: Page) {
  // The outgoing document would otherwise keep making API requests after its Session expires.
  await page.goto("about:blank");
  await expect(await page.request.post("/api/auth/sign-out")).toBeOK();
}

function readStoredViews(page: Page) {
  return page.evaluate(
    (prefix) =>
      Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith(prefix))),
    storagePrefix,
  );
}

function width(locator: Locator) {
  return locator.evaluate((element) => element.getBoundingClientRect().width);
}

function height(locator: Locator) {
  return locator.evaluate((element) => element.getBoundingClientRect().height);
}

async function dragColumn(page: Page, handle: Locator, target: Locator) {
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error("Both reorder handles must be visible");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + 2, { steps: 10 });
  await page.mouse.up();
}

async function startColumnResize(page: Page, handle: Locator) {
  const resizeBox = await handle.boundingBox();
  if (!resizeBox) throw new Error("Resize handle must be visible");
  const x = resizeBox.x + resizeBox.width / 2;
  const y = resizeBox.y + resizeBox.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 135, y, { steps: 10 });
}

test.describe("表格视图偏好", () => {
  const namespace = createRunNamespace();
  let fixtures: E2EAdminFixtures;

  test.beforeAll(async () => {
    fixtures = await E2EAdminFixtures.create(namespace);
  });

  test.afterAll(async () => {
    if (fixtures) {
      try {
        await fixtures.cleanup();
      } finally {
        await fixtures.dispose();
      }
    }
  });

  test("视图设置即时生效，刷新与路由往返后恢复，重置清除已保存的视图", async ({ page }) => {
    await fixtures.provisionUser({
      username: namespace.userAUsername,
      name: namespace.userAName,
      email: namespace.userAEmail,
      password: namespace.userPassword,
    });
    const errors = observePageErrors(page);
    await signIn(page);
    await page.setViewportSize({ width: 1920, height: 920 });
    const search = new URLSearchParams({
      keyword: namespace.userAUsername,
      pageSize: "10",
      sortBy: "name",
      sortOrder: "asc",
      status: "active",
    });
    await page.goto(usersPath + "?" + search);
    await waitForTableReady(page);
    const originalUrl = page.url();
    const table = mainTable(page);
    const headers = table.locator("thead th").filter({ hasNot: page.getByRole("checkbox") });
    const userRow = table.locator("tbody tr").filter({
      has: page.getByText(namespace.userAUsername, { exact: true }),
    });
    const cells = userRow.getByRole("cell").filter({ hasNot: page.getByRole("checkbox") });
    await expect(userRow).toBeVisible();
    await expect(headers).toHaveText(defaultHeaders);
    const handle = page.getByRole("button", { name: "调整「用户名」列宽", exact: true });
    const usernameHeader = table.getByRole("columnheader").filter({ has: handle });
    const defaultWidth = await width(usernameHeader);
    const defaultRowHeight = await height(userRow);

    const listRequests: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === "/api/users") {
        listRequests.push(request.url());
      }
    });
    const options = await openViewOptions(page);
    await page.keyboard.press("Escape");
    await expect(options).toBeHidden();
    await handle.click();
    expect(await readStoredViews(page)).toEqual({});

    await openViewOptions(page);
    await expect(densityOption(options, "默认")).toBeChecked();
    await densityOption(options, "紧凑").click();
    await expect(table).toHaveAttribute("data-density", "compact");
    await expect.poll(() => height(userRow)).toBeLessThan(defaultRowHeight);
    await densityOption(options, "默认").click();
    await expect(table).toHaveAttribute("data-density", "default");
    await densityOption(options, "宽松").click();
    await expect(table).toHaveAttribute("data-density", "comfortable");
    await expect.poll(() => height(userRow)).toBeGreaterThan(defaultRowHeight);

    await expect(options.getByRole("checkbox", { name: "操作", exact: true })).toHaveCount(0);
    await options.getByRole("checkbox", { name: "脱敏手机号", exact: true }).click();
    await expect(table.getByRole("columnheader", { name: /手机号/ })).toHaveCount(0);
    await options.getByRole("button", { name: "上移「姓名」列", exact: true }).click();
    await expect(headers.first()).toHaveText("姓名");
    await expect(cells.first()).toHaveText(namespace.userAName);
    await dragColumn(
      page,
      options.getByRole("button", { name: "拖动「所属部门」列", exact: true }),
      options.getByRole("button", { name: "拖动「姓名」列", exact: true }),
    );
    await expect(
      options.getByRole("button", { name: "上移「所属部门」列", exact: true }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(options).toBeHidden();

    const customizedHeaders = ["所属部门", "姓名", "用户名", "角色", "状态", "创建时间", "操作"];
    await expect(headers).toHaveText(customizedHeaders);
    const initialWidth = await width(usernameHeader);
    const beforeResize = await readStoredViews(page);
    await startColumnResize(page, handle);
    await expect.poll(() => width(usernameHeader)).toBeGreaterThan(initialWidth + 70);
    const resizedWidth = await width(usernameHeader);
    await expect.poll(() => width(cells.nth(2))).toBeCloseTo(resizedWidth, 0);
    expect(await readStoredViews(page)).toEqual(beforeResize);
    await page.mouse.up();
    await expect.poll(() => readStoredViews(page)).not.toEqual(beforeResize);

    async function expectCustomizedView() {
      await waitForTableReady(page);
      await expect(table.locator("thead th").first().getByRole("checkbox")).toBeVisible();
      await expect(userRow.getByRole("cell").first().getByRole("checkbox")).toBeVisible();
      await expect(table).toHaveAttribute("data-density", "comfortable");
      await expect(headers).toHaveText(customizedHeaders);
      await expect(cells).toHaveCount(customizedHeaders.length);
      await expect(cells.nth(1)).toHaveText(namespace.userAName);
      await expect(cells.nth(2)).toContainText(namespace.userAUsername);
      await expect.poll(() => width(usernameHeader)).toBeCloseTo(resizedWidth, 0);
      await expect(viewOptionsButton(page)).toHaveAccessibleDescription("已应用自定义视图");
      await expect(page).toHaveURL(originalUrl);
    }

    await expectCustomizedView();
    expect(listRequests).toEqual([]);
    await page.reload();
    await expectCustomizedView();

    const sidebar = page.getByRole("navigation", { name: "后台导航" });
    await sidebar.getByRole("button", { name: "日志管理", exact: true }).click();
    await sidebar.locator('a[href="/logs/audit"]').click();
    await expect(page).toHaveURL(/\/logs\/audit$/);
    await expect(table.getByRole("columnheader", { name: /请求接口/ })).toBeVisible();
    await expect(table).toHaveAttribute("data-density", "default");
    await expect(viewOptionsButton(page)).not.toHaveAccessibleDescription("已应用自定义视图");
    await page.goBack();
    await expectCustomizedView();

    await handle.dblclick();
    await expect.poll(() => width(usernameHeader)).toBeCloseTo(initialWidth, 0);
    await expect(table).toHaveAttribute("data-density", "comfortable");
    await expect(headers).toHaveText(customizedHeaders);
    await startColumnResize(page, handle);
    await page.mouse.up();
    await expect.poll(() => width(usernameHeader)).toBeCloseTo(resizedWidth, 0);
    await (
      await openViewOptions(page)
    )
      .getByRole("button", { name: "重置视图", exact: true })
      .click();
    await expect(table).toHaveAttribute("data-density", "default");
    await expect(headers).toHaveText(defaultHeaders);
    await expect(viewOptionsButton(page)).not.toHaveAccessibleDescription("已应用自定义视图");
    await expect.poll(() => width(usernameHeader)).toBeCloseTo(defaultWidth, 0);
    await expect.poll(() => readStoredViews(page)).toEqual({});

    await page.reload();
    await waitForTableReady(page);
    await expect(userRow).toBeVisible();
    await expect(table).toHaveAttribute("data-density", "default");
    await expect(headers).toHaveText(defaultHeaders);
    await expect(viewOptionsButton(page)).not.toHaveAccessibleDescription("已应用自定义视图");
    expect(errors).toEqual([]);
  });

  test("同一浏览器中的 User 分别保存视图，Impersonation 调整与重置仅在当前会话生效", async ({
    page,
  }) => {
    const errors = observePageErrors(page);
    await signIn(page);
    const role = await page.request.post("/api/roles", {
      data: {
        code: namespace.roleCode,
        name: namespace.roleName,
        dataScope: "DEPT",
        permissionCodes: ["system:user:list", "system:dept:list", "system:role:list"],
      },
    });
    expect(role.status()).toBe(201);
    const createdRole = (await role.json()) as { id: number; code: string };
    fixtures.trackRole(createdRole);

    const target = await fixtures.provisionUser({
      username: namespace.userBUsername,
      name: namespace.userBName,
      email: namespace.userBEmail,
      password: namespace.userPassword,
      roleIds: [createdRole.id],
    });
    const targetCredentials = {
      username: namespace.userBUsername,
      password: namespace.userPassword,
    };
    const table = mainTable(page);
    await page.goto(usersPath);
    await densityOption(await openViewOptions(page), "宽松").click();
    await expect(table).toHaveAttribute("data-density", "comfortable");

    await signOut(page);
    await signIn(page, targetCredentials);
    await page.goto(usersPath);
    await expect(table).toHaveAttribute("data-density", "default");
    await expect(table.getByText(namespace.userBUsername, { exact: true })).toBeVisible();
    await expect(table.getByRole("checkbox")).toHaveCount(0);
    await densityOption(await openViewOptions(page), "紧凑").click();
    await expect(table).toHaveAttribute("data-density", "compact");

    await signOut(page);
    await signIn(page);
    await page.goto(usersPath);
    await expect(table).toHaveAttribute("data-density", "comfortable");
    const savedViews = await readStoredViews(page);
    expect(Object.keys(savedViews)).toHaveLength(2);

    await page.goto("about:blank");
    const started = await page.request.post(
      "/api/users/" + encodeURIComponent(target.id) + "/impersonate",
    );
    await expect(started).toBeOK();
    await page.goto(usersPath);
    const impersonationBanner = page.getByText(/当前处于模拟登录/u);
    await expect(impersonationBanner).toBeVisible();
    await expect(table).toHaveAttribute("data-density", "default");
    const options = await openViewOptions(page);
    await densityOption(options, "宽松").click();
    await expect(table).toHaveAttribute("data-density", "comfortable");
    expect(await readStoredViews(page)).toEqual(savedViews);
    await options.getByRole("button", { name: "重置视图", exact: true }).click();
    await expect(table).toHaveAttribute("data-density", "default");
    expect(await readStoredViews(page)).toEqual(savedViews);

    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "结束模拟", exact: true }).click();
    await expect(impersonationBanner).toBeHidden();
    await expect(table).toHaveAttribute("data-density", "comfortable");
    await signOut(page);
    await signIn(page, targetCredentials);
    await page.goto(usersPath);
    await expect(table).toHaveAttribute("data-density", "compact");
    expect(await readStoredViews(page)).toEqual(savedViews);
    expect(errors).toEqual([]);
  });

  test("损坏快照使用默认视图，旧快照保留有效偏好并恢复新增列", async ({ page }) => {
    const errors = observePageErrors(page);
    await signIn(page);
    const search = new URLSearchParams({ keyword: E2E_CONFIG.adminUsername });
    await page.goto(usersPath + "?" + search);
    const table = mainTable(page);
    const headers = table.locator("thead th").filter({ hasNot: page.getByRole("checkbox") });
    await densityOption(await openViewOptions(page), "宽松").click();
    await expect.poll(async () => Object.keys(await readStoredViews(page))).toHaveLength(1);
    const [key] = Object.keys(await readStoredViews(page));
    if (!key) throw new Error("The customized view must have a saved snapshot");

    await page.evaluate((key) => localStorage.setItem(key, "{broken"), key);
    await page.reload();
    await expect(table.locator("tbody")).toContainText(E2E_CONFIG.adminUsername);
    await expect(table).toHaveAttribute("data-density", "default");
    await expect(headers).toHaveText(defaultHeaders);

    await page.evaluate((key) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          density: "compact",
          columnOrder: ["retired", "name", "username", "createdAt", "actions"],
          columnVisibility: { retired: false, phoneMasked: false, actions: false },
          columnSizing: { retired: 650, name: 360, username: -3 },
        }),
      );
    }, key);
    await page.reload();
    await expect(table).toHaveAttribute("data-density", "compact");
    await expect(headers).toHaveText([
      "姓名",
      "用户名",
      "创建时间",
      "所属部门",
      "角色",
      "状态",
      "操作",
    ]);
    await expect.poll(() => width(headers.first())).toBeGreaterThanOrEqual(360);
    await expect(viewOptionsButton(page)).toHaveAccessibleDescription("已应用自定义视图");

    const options = await openViewOptions(page);
    for (const name of ["用户名", "创建时间", "所属部门", "角色", "状态"]) {
      await options.getByRole("checkbox", { name, exact: true }).click();
    }
    await expect(options.getByRole("checkbox", { name: "姓名", exact: true })).toBeDisabled();
    await expect(headers).toHaveText(["姓名", "操作"]);
    await expect(table.locator("thead th").first().getByRole("checkbox")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("视图设置在小视口滚动列列表并保留底部操作", async ({ page }) => {
    await signIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/system/roles");

    const options = await openViewOptions(page);
    const viewport = options.locator("[data-slot='scroll-area-viewport']");
    await expect(options.getByText("7 / 7 列可见", { exact: true })).toBeVisible();
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollHeight - element.clientHeight))
      .toBe(0);

    await page.keyboard.press("Escape");
    await expect(options).toBeHidden();
    await page.setViewportSize({ width: 390, height: 500 });
    await openViewOptions(page);

    const density = options.getByRole("radiogroup", { name: "行密度" });
    const reset = options.getByRole("button", { name: "重置视图", exact: true });
    await expect(density).toBeInViewport({ ratio: 1 });
    await expect(reset).toBeInViewport({ ratio: 1 });
    await viewport.hover();
    await page.mouse.wheel(0, 400);
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(density).toBeInViewport({ ratio: 1 });
    await expect(reset).toBeInViewport({ ratio: 1 });
  });

  test("宽屏铺满容器，窄屏拖拽和横向滚动时操作列保持固定", async ({ page }) => {
    const errors = observePageErrors(page);
    await signIn(page);
    await page.setViewportSize({ width: 1920, height: 920 });
    await page.goto("/monitor/online");
    // The controls can be ready before SSE populates any online Session rows.
    const options = await openViewOptions(page);
    await page.keyboard.press("Escape");
    await expect(options).toBeHidden();

    const table = mainTable(page);
    const scrollArea = table.locator("..");
    await expect
      .poll(() => width(table))
      .toBeCloseTo(await scrollArea.evaluate((el) => el.clientWidth), 0);

    await page.setViewportSize({ width: 900, height: 900 });
    expect(await scrollArea.evaluate((el) => el.scrollWidth)).toBeGreaterThan(
      await scrollArea.evaluate((el) => el.clientWidth),
    );
    const actions = table.getByRole("columnheader", { name: "操作", exact: true });
    const right = () => actions.evaluate((el) => el.getBoundingClientRect().right);
    const initialRight = await right();
    const handle = page.getByRole("button", { name: "调整「在线用户」列宽", exact: true });
    const userHeader = table.getByRole("columnheader").filter({ has: handle });
    const initialWidth = await width(userHeader);
    await startColumnResize(page, handle);
    await expect.poll(() => width(userHeader)).toBeGreaterThan(initialWidth + 70);
    await expect.poll(right).toBeCloseTo(initialRight, 0);
    await page.mouse.up();
    await scrollArea.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    expect(await scrollArea.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await expect.poll(right).toBeCloseTo(initialRight, 0);
    expect(errors).toEqual([]);
  });
});
