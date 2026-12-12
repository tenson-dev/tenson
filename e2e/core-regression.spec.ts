import { readFile } from "node:fs/promises";

import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2E_ZH_CN,
  E2EAdminFixtures,
  isValidXlsxBuffer,
  loginViaUI,
  openLoginPage,
} from "./helpers/fixtures";

async function toggleRolePermissionCheckbox(
  dialog: Locator,
  permissionCode: string,
): Promise<void> {
  await dialog
    .getByRole("checkbox", {
      name: new RegExp(`${permissionCode.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    })
    .click();
}

async function createUserViaUI(
  page: Page,
  fixtures: E2EAdminFixtures,
  input: {
    readonly username: string;
    readonly name: string;
    readonly email: string;
    readonly password: string;
    readonly deptName: string;
    readonly roleName: string;
  },
): Promise<{ id: string; username: string }> {
  await page.getByRole("button", { name: "新增用户", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增用户" });
  await expect(dialog).toBeVisible();

  await dialog.locator("#user-create-username").fill(input.username);
  await dialog.locator("#user-create-name").fill(input.name);
  await dialog.locator("#user-create-email").fill(input.email);
  await dialog.locator("#user-create-password").fill(input.password);
  await expect(dialog.getByRole("textbox", { name: "手机号（可选）", exact: true })).toBeEditable();
  await dialog.getByRole("button", { name: input.deptName, exact: true }).click();
  await dialog.locator("label", { hasText: input.roleName }).click();

  const createResponsePromise = page.waitForResponse(
    (res) =>
      res.url().endsWith("/api/users") && res.request().method() === "POST" && res.status() === 201,
  );
  await dialog.getByRole("button", { name: "确认新增", exact: true }).click();
  const createResponse = await createResponsePromise;
  const created = (await createResponse.json()) as { id: string; username: string };
  fixtures.trackUser({ id: created.id, username: created.username });

  await expect(dialog).toBeHidden();
  await expect(page.locator("tbody")).toContainText(input.username);
  return created;
}

test.describe.serial("Core E2E Regression Suite", () => {
  const ns = createRunNamespace();
  let fixtures: E2EAdminFixtures;

  test.beforeAll(async () => {
    fixtures = await E2EAdminFixtures.create(ns);
    await fixtures.getRootDepartmentId();
  });

  test.afterAll(async () => {
    if (fixtures) {
      await fixtures.cleanup();
      await fixtures.dispose();
    }
  });

  test("1. Sign-in error, Super Admin navigation, and sign-out", async ({ page }) => {
    await openLoginPage(page);

    await page.locator("#login-username").fill(E2E_CONFIG.adminUsername);
    await page.locator("#login-password").fill("WrongPassword999!");
    await page.getByRole("button", { name: "登录", exact: true }).click();

    await expect(page.locator('form [role="alert"]')).toContainText("用户名或密码错误");
    await expect(page).toHaveURL(/\/login/);

    await page.locator("#login-password").fill(E2E_CONFIG.adminPassword);
    await page.getByRole("button", { name: "登录", exact: true }).click();

    await expect(page).toHaveURL((url) => url.pathname === "/");
    await expect(page.getByRole("heading", { name: "当前会话与权限快照" })).toBeVisible();

    const sidebarNav = page.getByRole("navigation", { name: "后台导航" });
    await expect(sidebarNav.getByRole("link", { name: "部门管理" })).toBeVisible();
    await expect(sidebarNav.getByRole("link", { name: "角色管理" })).toBeVisible();
    const users = sidebarNav.getByRole("link", { name: "用户管理" });
    await expect(users).toBeVisible();
    await expect(sidebarNav.getByRole("link", { name: "在线用户" })).toBeVisible();

    await expect(users).toHaveAccessibleDescription("");
    await page.getByRole("button", { name: "收起侧边栏" }).click();
    await users.hover();
    await expect(page.getByRole("tooltip", { name: "用户管理" })).toBeVisible();
    await users.press("ControlOrMeta+b");
    await expect(page.getByRole("button", { name: "收起侧边栏" })).toBeVisible();
    await expect(users).toBeFocused();
    await expect(users).toHaveAccessibleDescription("");

    await page.getByRole("button", { name: "用户菜单" }).click();
    const signOutResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/sign-out" &&
        response.request().method() === "POST",
    );
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    expect((await signOutResponse).status()).toBe(200);
    await expect(page).toHaveURL((url) => url.pathname === "/login");
    await page.goto("/system/users");
    await expect(page).toHaveURL(
      (url) => url.pathname === "/login" && url.searchParams.get("redirect") === "/system/users",
    );
  });

  test("2. Department, DEPT Data Scope Role, User creation and cross-department isolation", async ({
    browser,
  }) => {
    const adminContext = await browser.newContext(E2E_ZH_CN);
    const adminPage = await adminContext.newPage();

    try {
      await loginViaUI(adminPage, {
        username: E2E_CONFIG.adminUsername,
        password: E2E_CONFIG.adminPassword,
      });

      // Create deptA and deptB under root Department via /system/departments.
      await adminPage
        .getByRole("navigation", { name: "后台导航" })
        .getByRole("link", { name: "部门管理" })
        .click();
      await expect(adminPage).toHaveURL(/\/system\/departments/);
      await expect(adminPage.getByRole("heading", { name: "部门管理" })).toBeVisible();
      await expect(adminPage.locator("tbody tr").first()).toBeVisible();

      for (const deptName of [ns.deptAName, ns.deptBName]) {
        await adminPage.getByRole("button", { name: "新增部门", exact: true }).click();
        const deptDialog = adminPage.getByRole("dialog", { name: "新增部门" });
        await expect(deptDialog).toBeVisible();
        await deptDialog.locator("#dept-create-name").fill(deptName);

        const createDeptPromise = adminPage.waitForResponse(
          (res) =>
            res.url().endsWith("/api/departments") &&
            res.request().method() === "POST" &&
            res.status() === 201,
        );
        await deptDialog.getByRole("button", { name: "确认新增", exact: true }).click();
        const deptRes = await createDeptPromise;
        const createdDept = (await deptRes.json()) as {
          id: number;
          parentId: number | null;
          path: string;
        };
        fixtures.trackDepartment(createdDept);
        await expect(deptDialog).toBeHidden();
        await adminPage.getByRole("button", { name: "全部展开", exact: true }).click();
        await expect(adminPage.locator("tbody")).toContainText(deptName);
      }

      // Create Role with DATA_SCOPES.DEPT and read-only User + Department permissions.
      await adminPage
        .getByRole("navigation", { name: "后台导航" })
        .getByRole("link", { name: "角色管理" })
        .click();
      await expect(adminPage).toHaveURL(/\/system\/roles/);
      await expect(adminPage.getByRole("heading", { name: "角色管理" })).toBeVisible();
      await expect(adminPage.locator("tbody tr").first()).toBeVisible();

      await adminPage.getByRole("button", { name: "新增角色", exact: true }).click();
      const roleDialog = adminPage.getByRole("dialog", { name: "新增角色" });
      await expect(roleDialog).toBeVisible();

      await roleDialog.locator("#role-code").fill(ns.roleCode);
      await roleDialog.locator("#role-name").fill(ns.roleName);
      await roleDialog.locator("#role-datascope").click();
      await adminPage.getByRole("option", { name: /仅本部门/ }).click();

      // Selecting a parent permission checks its subtree; uncheck action children to keep list-only.
      await toggleRolePermissionCheckbox(roleDialog, "system:dept:list");
      for (const childPerm of ["system:dept:create", "system:dept:update", "system:dept:delete"]) {
        await toggleRolePermissionCheckbox(roleDialog, childPerm);
      }

      await toggleRolePermissionCheckbox(roleDialog, "system:user:list");
      for (const childPerm of [
        "system:user:create",
        "system:user:update",
        "system:user:delete",
        "system:user:reset-password",
        "system:user:impersonate",
        "system:user:view-phone",
        "system:user:export",
        "system:user:import",
      ]) {
        await toggleRolePermissionCheckbox(roleDialog, childPerm);
      }

      await expect(roleDialog.getByText("已勾选 2 项")).toBeVisible();

      const createRolePromise = adminPage.waitForResponse(
        (res) =>
          res.url().endsWith("/api/roles") &&
          res.request().method() === "POST" &&
          res.status() === 201,
      );
      await roleDialog.getByRole("button", { name: "保存角色", exact: true }).click();
      const roleRes = await createRolePromise;
      const createdRole = (await roleRes.json()) as { id: number; code: string };
      fixtures.trackRole(createdRole);
      await expect(roleDialog).toBeHidden();
      await expect(adminPage.locator("tbody")).toContainText(ns.roleName);

      // Create userA (in deptA) and userB (in deptB) with the DEPT-scoped Role.
      await adminPage
        .getByRole("navigation", { name: "后台导航" })
        .getByRole("link", { name: "用户管理" })
        .click();
      await expect(adminPage).toHaveURL(/\/system\/users/);
      await expect(adminPage.getByRole("heading", { name: "用户管理" })).toBeVisible();
      await expect(adminPage.locator("tbody tr").first()).toBeVisible();

      await createUserViaUI(adminPage, fixtures, {
        username: ns.userAUsername,
        name: ns.userAName,
        email: ns.userAEmail,
        password: ns.userPassword,
        deptName: ns.deptAName,
        roleName: ns.roleName,
      });

      await createUserViaUI(adminPage, fixtures, {
        username: ns.userBUsername,
        name: ns.userBName,
        email: ns.userBEmail,
        password: ns.userPassword,
        deptName: ns.deptBName,
        roleName: ns.roleName,
      });
    } finally {
      await adminContext.close();
    }

    // Verify cross-department Data Scope & action isolation in an isolated browser context as userA.
    const userContext = await browser.newContext(E2E_ZH_CN);
    const userPage = await userContext.newPage();

    try {
      await loginViaUI(userPage, {
        username: ns.userAUsername,
        password: ns.userPassword,
      });

      const userNav = userPage.getByRole("navigation", { name: "后台导航" });
      await expect(userNav.getByRole("link", { name: "用户管理" })).toBeVisible();
      await expect(userNav.getByRole("link", { name: "角色管理" })).toHaveCount(0);

      await userNav.getByRole("link", { name: "用户管理" }).click();
      await expect(userPage).toHaveURL(/\/system\/users/);
      await expect(userPage.getByRole("heading", { name: "用户管理" })).toBeVisible();

      const tbody = userPage.locator("tbody");
      await expect(tbody).toContainText(ns.userAUsername);
      await expect(tbody).not.toContainText(ns.userBUsername);

      await expect(userPage.getByRole("button", { name: "新增用户" })).toHaveCount(0);
      await expect(userPage.getByRole("button", { name: "删除" })).toHaveCount(0);

      await userPage.goto("/system/roles");
      await expect(userPage).toHaveURL(/\/403/);
      await expect(userPage.getByRole("heading", { name: "暂无访问权限" })).toBeVisible();
    } finally {
      await userContext.close();
    }
  });

  test("3. List filtering, pagination URL Search Params and hard reload state restoration", async ({
    browser,
  }) => {
    const adminContext = await browser.newContext(E2E_ZH_CN);
    const page = await adminContext.newPage();

    try {
      await loginViaUI(page, {
        username: E2E_CONFIG.adminUsername,
        password: E2E_CONFIG.adminPassword,
      });

      await page
        .getByRole("navigation", { name: "后台导航" })
        .getByRole("link", { name: "用户管理" })
        .click();
      await expect(page).toHaveURL(/\/system\/users/);
      await expect(page.getByRole("heading", { name: "用户管理" })).toBeVisible();
      await expect(page.locator("tbody tr").first()).toBeVisible();

      const searchInput = page.getByPlaceholder("搜索用户名、姓名、邮箱或完整手机号…");
      await searchInput.fill(ns.userAUsername);
      await expect(page).toHaveURL(new RegExp(`keyword=${ns.userAUsername}`));

      await page.getByRole("button", { name: /^状态/ }).click();
      await page.getByRole("menuitemradio", { name: "正常" }).click();
      await expect(page).toHaveURL(/status=active/);

      await page.getByRole("combobox", { name: "每页条数" }).click();
      await page.getByRole("option", { name: "10", exact: true }).click();
      await expect(page).toHaveURL(/pageSize=10/);

      const tbody = page.locator("tbody");
      await expect(tbody).toContainText(ns.userAUsername);
      await expect(tbody).not.toContainText(ns.userBUsername);

      await page.reload();

      await expect(page).toHaveURL(new RegExp(`keyword=${ns.userAUsername}`));
      await expect(page).toHaveURL(/status=active/);
      await expect(page).toHaveURL(/pageSize=10/);

      await expect(searchInput).toHaveValue(ns.userAUsername);
      await expect(page.getByRole("button", { name: /^状态/ })).toContainText("正常");
      await expect(page.getByRole("combobox", { name: "每页条数" })).toContainText("10");

      await expect(tbody).toContainText(ns.userAUsername);
      await expect(tbody).not.toContainText(ns.userBUsername);
    } finally {
      await adminContext.close();
    }
  });

  test("4. Excel export supports synchronous .xlsx download and asynchronous Export Job center", async ({
    browser,
  }) => {
    const adminContext = await browser.newContext(E2E_ZH_CN);
    const page = await adminContext.newPage();

    try {
      await loginViaUI(page, {
        username: E2E_CONFIG.adminUsername,
        password: E2E_CONFIG.adminPassword,
      });

      await page
        .getByRole("navigation", { name: "后台导航" })
        .getByRole("link", { name: "用户管理" })
        .click();
      await expect(page).toHaveURL(/\/system\/users/);
      await expect(page.getByRole("heading", { name: "用户管理" })).toBeVisible();
      await expect(page.locator("tbody tr").first()).toBeVisible();

      // 4a. Filtered single-row export -> synchronous .xlsx stream download (<= SYNC_EXPORT_MAX_ROWS).
      const searchInput = page.getByPlaceholder("搜索用户名、姓名、邮箱或完整手机号…");
      await searchInput.fill(ns.userAUsername);
      await expect(page).toHaveURL(new RegExp(`keyword=${ns.userAUsername}`));
      await expect(page.getByText(/共 1 条/)).toBeVisible();

      const syncDownloadPromise = page.waitForEvent("download");
      const syncExportResPromise = page.waitForResponse(
        (res) => res.url().includes("/api/users/export") && res.request().method() === "GET",
      );
      await page.getByRole("button", { name: "导出 Excel", exact: true }).click();
      const [syncDownload, syncExportRes] = await Promise.all([
        syncDownloadPromise,
        syncExportResPromise,
      ]);

      expect(syncExportRes.status()).toBe(200);
      expect(syncDownload.suggestedFilename()).toMatch(/\.xlsx$/);
      const syncPath = await syncDownload.path();
      if (!syncPath) {
        throw new Error("Expected synchronous .xlsx download path");
      }
      const syncBuffer = await readFile(syncPath);
      expect(isValidXlsxBuffer(syncBuffer)).toBe(true);

      // 4b. Unfiltered export (>= 3 Users > SYNC_EXPORT_MAX_ROWS=1) -> async Export Job -> SSE -> Export Center download.
      await page.getByRole("button", { name: "清除搜索", exact: true }).click();
      await expect(page).toHaveURL((url) => !url.searchParams.has("keyword"));
      await expect(page.locator("tbody")).toContainText(ns.userBUsername);

      const asyncExportResPromise = page.waitForResponse(
        (res) => res.url().includes("/api/users/export") && res.request().method() === "GET",
      );
      await page.getByRole("button", { name: "导出 Excel", exact: true }).click();
      const asyncExportRes = await asyncExportResPromise;

      expect(
        asyncExportRes.status(),
        "API must run with SYNC_EXPORT_MAX_ROWS=1 to verify async Export Job handoff",
      ).toBe(202);
      const asyncPayload = (await asyncExportRes.json()) as {
        mode: "async";
        job: { id: number; fileName: string };
      };
      expect(asyncPayload.mode).toBe("async");
      expect(asyncPayload.job.id).toBeGreaterThan(0);

      await expect(
        page
          .getByRole("region", { name: "通知" })
          .getByText(`导出任务「${asyncPayload.job.fileName}」已完成`),
      ).toBeVisible({ timeout: 20_000 });

      await page.getByRole("button", { name: /我的导出记录/ }).click();
      const exportSheet = page.getByRole("dialog", { name: "我的导出记录" });
      await expect(exportSheet).toBeVisible();

      const jobCard = exportSheet.getByTestId(`export-job-${asyncPayload.job.id}`);
      await expect(jobCard).toContainText("已完成");

      adminContext.on("page", (popup) => {
        void popup.close().catch(() => undefined);
      });

      const downloadUrlPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/exports/${asyncPayload.job.id}/download-url`) &&
          res.request().method() === "GET",
      );
      await jobCard.getByRole("button", { name: "受控下载" }).click();
      const downloadUrlRes = await downloadUrlPromise;
      expect(downloadUrlRes.status()).toBe(200);
      const { downloadUrl } = (await downloadUrlRes.json()) as { downloadUrl: string };
      expect(downloadUrl).toMatch(/^https?:\/\//);

      const artifactRes = await page.request.get(downloadUrl);
      expect(artifactRes.status()).toBe(200);
      const artifactBuffer = await artifactRes.body();
      expect(isValidXlsxBuffer(artifactBuffer)).toBe(true);
    } finally {
      await adminContext.close();
    }
  });

  test("5. Real-time online Session forced logout pushes SSE modal and rejects subsequent navigation", async ({
    browser,
  }) => {
    const userContext = await browser.newContext(E2E_ZH_CN);
    const adminContext = await browser.newContext(E2E_ZH_CN);
    const userPage = await userContext.newPage();
    const adminPage = await adminContext.newPage();

    try {
      const sseStreamPromise = userPage.waitForResponse(
        (res) => res.url().includes("/api/events/stream") && res.status() === 200,
      );
      await loginViaUI(userPage, {
        username: ns.userAUsername,
        password: ns.userPassword,
      });
      await sseStreamPromise;

      await loginViaUI(adminPage, {
        username: E2E_CONFIG.adminUsername,
        password: E2E_CONFIG.adminPassword,
      });

      await adminPage
        .getByRole("navigation", { name: "后台导航" })
        .getByRole("link", { name: "在线用户" })
        .click();
      await expect(adminPage).toHaveURL(/\/monitor\/online/);
      await expect(adminPage.getByRole("heading", { name: "在线用户" })).toBeVisible();
      await expect(adminPage.locator("tbody tr").first()).toBeVisible();

      const searchInput = adminPage.getByPlaceholder("搜索用户名、姓名或来源 IP…");
      await searchInput.fill(ns.userAUsername);

      const targetRow = adminPage.locator("tbody tr", { hasText: `@${ns.userAUsername}` }).first();
      await expect(targetRow).toBeVisible();
      await targetRow.getByRole("button", { name: "强退会话" }).click();

      const confirmDialog = adminPage.getByRole("alertdialog");
      await expect(confirmDialog).toBeVisible();

      const revokeResPromise = adminPage.waitForResponse(
        (res) =>
          res.url().includes("/api/monitor/online/sessions/") &&
          res.request().method() === "DELETE" &&
          res.status() === 200,
      );
      await confirmDialog.getByRole("button", { name: "确认强退" }).click();
      await revokeResPromise;

      const forcedLogoutModal = userPage.getByRole("dialog");
      await expect(forcedLogoutModal).toBeVisible({ timeout: 10_000 });
      await expect(forcedLogoutModal).toContainText("当前会话已下线");

      const meRes = await userPage.request.get("/api/me");
      expect(meRes.status()).toBe(401);

      await userPage.goto("/system/users");
      await expect(userPage).toHaveURL(/\/login/);
    } finally {
      await userContext.close();
      await adminContext.close();
    }
  });
});

test("通知公告草稿在重新打开列表后仍能预览保存的正文", async ({ page }) => {
  const title = `E2E 公告 ${createRunNamespace().suffix}`;
  const body = "草稿中的公告正文";
  await loginViaUI(page, {
    username: E2E_CONFIG.adminUsername,
    password: E2E_CONFIG.adminPassword,
  });
  await page
    .getByRole("navigation", { name: "后台导航" })
    .getByRole("link", { name: "通知公告", exact: true })
    .click();
  await page.getByRole("button", { name: "新增公告", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "起草通知公告" });
  await editor.locator("#notice-title").fill(title);
  await editor.getByRole("textbox", { name: "公告正文富文本编辑器" }).fill(body);
  const created = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/notices" && res.request().method() === "POST",
  );
  await editor.getByRole("button", { name: "保存为草稿" }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const { id, updatedAt } = (await response.json()) as { id: number; updatedAt: string };
  try {
    await expect(editor).toBeHidden();
    await page.reload();
    await page.getByRole("button", { name: title, exact: true }).click();
    await expect(page.getByRole("dialog", { name: title }).getByText(body)).toBeVisible();
  } finally {
    await expect(
      await page.request.delete(`/api/notices/${id}`, { params: { expectedUpdatedAt: updatedAt } }),
    ).toBeOK();
  }
});

test("缓存监控可切换权限快照与数据字典命名空间", async ({ page }) => {
  await loginViaUI(page, {
    username: E2E_CONFIG.adminUsername,
    password: E2E_CONFIG.adminPassword,
  });
  await page
    .getByRole("navigation", { name: "后台导航" })
    .getByRole("link", { name: "缓存监控", exact: true })
    .click();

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
