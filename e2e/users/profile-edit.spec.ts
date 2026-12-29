import { expect, test } from "@playwright/test";

import {
  createRunNamespace,
  E2EAdminFixtures,
  signIn,
  waitForTableReady,
} from "../helpers/fixtures";

test("编辑邮箱不会覆盖另一窗口已保存的姓名", async ({ page }) => {
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  try {
    const user = await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
    });
    await signIn(page.request);
    await page.goto("/system/users?keyword=" + user.username);
    await waitForTableReady(page);
    const row = page.getByRole("row").filter({ hasText: user.username });
    await row.getByRole("button", { name: `编辑 ${user.username}`, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#user-edit-email").fill(ns.userBEmail);
    await expect(
      await page.request.patch("/api/users/" + user.id, { data: { name: ns.userBName } }),
    ).toBeOK();
    await dialog.getByRole("button", { name: "保存修改" }).click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText(ns.userBEmail);
    await expect(row).toContainText(ns.userBName);
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});

test("在用户管理修改本人姓名后菜单和个人中心立即使用新姓名", async ({ page, request }) => {
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  try {
    await signIn(request);
    const role = await request.post("/api/roles", {
      data: {
        code: ns.roleCode,
        name: ns.roleName,
        dataScope: "DEPT",
        permissionCodes: [
          "system:user:list",
          "system:user:update",
          "system:dept:list",
          "system:role:list",
        ],
      },
    });
    await expect(role).toBeOK();
    const created = (await role.json()) as { id: number; code: string };
    fixtures.trackRole(created);
    const user = await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
      roleIds: [created.id],
    });
    await signIn(page.request, user.username, ns.userPassword);
    await page.goto("/system/users?keyword=" + user.username);
    await waitForTableReady(page);
    const row = page.getByRole("row").filter({ hasText: user.username });
    await row.getByRole("button", { name: `编辑 ${user.username}`, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#user-edit-name").fill(ns.userBName);
    await dialog.getByRole("button", { name: "保存修改" }).click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText(ns.userBName);
    await page.getByRole("button", { name: "用户菜单" }).click();
    await expect(page.getByRole("menu").getByText(ns.userBName, { exact: true })).toBeVisible();
    await page.getByRole("menuitem", { name: "个人中心" }).click();
    await expect(page.getByRole("textbox", { name: "姓名", exact: true })).toHaveValue(
      ns.userBName,
    );
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});
