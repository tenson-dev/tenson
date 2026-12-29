import { expect, test } from "@playwright/test";

import {
  confirmDiscard,
  createRunNamespace,
  E2EAdminFixtures,
  signIn,
  waitForTableReady,
} from "../helpers/fixtures";

test("新增和编辑用户都能选择第 101 个角色，保存后重新打开仍勾选", async ({ page }) => {
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  try {
    await signIn(page.request);
    const created = await page.request.post("/api/roles", {
      data: { name: ns.roleName, code: ns.roleCode },
    });
    await expect(created).toBeOK();
    const role = (await created.json()) as { id: number; name: string; code: string };
    fixtures.trackRole(role);
    await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
    });
    const items = Array.from({ length: 100 }, (_, i) => ({
      id: role.id + i + 1,
      name: "角色" + i,
      code: "extra_" + i,
    }));
    items.push({ id: role.id, name: role.name, code: role.code });
    await page.route("**/api/roles/options", (route) => route.fulfill({ json: { items } }));
    await page.goto("/system/users?keyword=" + ns.userAUsername);
    await waitForTableReady(page);
    const edit = page
      .getByRole("row")
      .filter({ hasText: ns.userAUsername })
      .getByRole("button", { name: `编辑 ${ns.userAUsername}`, exact: true });
    await expect(edit).toBeVisible();
    await page.getByRole("button", { name: "新增用户", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const choice = dialog.getByRole("checkbox", { name: role.name, exact: true });
    await choice.click();
    await expect(choice).toBeChecked();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await confirmDiscard(page);
    await expect(dialog).toBeHidden();
    await edit.click();
    await choice.click();
    await dialog.getByRole("button", { name: "保存修改" }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await edit.click();
    await expect(choice).toBeChecked();
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});
