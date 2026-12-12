import { expect, test } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2EAdminFixtures,
  waitForTableReady,
} from "../helpers/fixtures";

test("用户管理按跨页勾选的有效目标批量启停，取消和失败保留选择", async ({ page }) => {
  test.setTimeout(90_000);
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  try {
    const created = [];
    for (const suffix of ["a", "b", "c", "d", "e"]) {
      const username = ns.prefix + "_" + suffix;
      const user = await fixtures.provisionUser({
        username,
        name: username,
        email: username + "@e2e.example.test",
        password: ns.userPassword,
      });
      created.push({ id: user.id, username });
    }
    await expect(
      await page.request.post("/api/auth/sign-in", {
        data: { username: E2E_CONFIG.adminUsername, password: E2E_CONFIG.adminPassword },
      }),
    ).toBeOK();
    const [first, second, , fourth] = created;
    await expect(
      await page.request.post(`/api/users/${second!.id}/status`, {
        data: { banned: true },
      }),
    ).toBeOK();

    const checkbox = (name: string) => page.getByRole("checkbox", { name, exact: true });
    const row = (suffix: string) => checkbox(`选择用户「${ns.prefix}_${suffix}」`);
    const header = checkbox("全选本页可选行");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const clear = button("清空全部选择");
    const dialog = page.getByRole("alertdialog");
    const summary = (total: number, onPage: number) =>
      page.getByText(`共选中 ${total} 项，本页 ${onPage} 项`, { exact: true });
    const route =
      "/system/users?keyword=" + ns.prefix + "&pageSize=2&sortBy=username&sortOrder=asc";
    await page.goto("/system/users?keyword=" + E2E_CONFIG.adminUsername);
    await waitForTableReady(page);
    await expect(checkbox(`选择用户「${E2E_CONFIG.adminUsername}」`)).toBeDisabled();
    await page.goto(route);
    await row("a").press("Space");
    await expect(header).toHaveAttribute("aria-checked", "mixed");
    await expect(button("批量启用（0）")).toBeDisabled();
    await header.press("Space");
    await expect(summary(2, 2)).toBeVisible();
    await expect(header).toBeChecked();
    await button("下一页").click();
    await expect(row("c")).not.toBeChecked();
    await expect(header).not.toBeChecked();
    await expect(summary(2, 0)).toBeVisible();
    await header.click();
    await expect(summary(4, 2)).toBeVisible();
    await header.click();
    await expect(summary(2, 0)).toBeVisible();
    await row("d").click();
    await expect(summary(3, 1)).toBeVisible();
    await expect(button("批量启用（1）")).toBeEnabled();

    const requests: unknown[] = [];
    const retry = Promise.withResolvers<void>();
    await page.route("**/api/users/status", async (intercepted) => {
      requests.push(intercepted.request().postDataJSON());
      if (requests.length === 1) {
        await intercepted.fulfill({ status: 503, json: { message: "状态更新暂时不可用" } });
        return;
      }
      if (requests.length === 2) await retry.promise;
      await intercepted.continue();
    });
    const disable = button("批量停用（2）");
    await disable.click();
    await expect(dialog).toContainText("各页共选中 3 人，将停用其中已启用的 2 人");
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();
    await expect(summary(3, 1)).toBeVisible();
    expect(requests).toEqual([]);

    await disable.click();
    const confirm = dialog.getByRole("button", { name: "确认停用" });
    await confirm.click();
    await expect(page.getByText("状态更新暂时不可用").first()).toBeVisible();
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(dialog.getByRole("button")).toHaveCount(2);
    await expect(dialog.getByRole("button").last()).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "取消" })).toBeDisabled();
    retry.resolve();
    await expect(dialog).toBeHidden();
    await expect(clear).toBeHidden();
    await expect(page.getByRole("row").filter({ has: row("d") })).toContainText("停用");
    await expect(page.getByRole("row").filter({ has: row("c") })).toContainText("正常");
    const payload = { banned: true, userIds: [first!.id, fourth!.id] };
    expect(requests).toEqual([payload, payload]);
    const readStatuses = async () => {
      const response = await page.request.get("/api/users", {
        params: { keyword: ns.prefix, sortBy: "username", sortOrder: "asc" },
      });
      const { items } = (await response.json()) as { items: { banned: boolean }[] };
      return items.map((user) => user.banned);
    };
    expect(await readStatuses()).toEqual([true, true, false, true, false]);

    await row("d").click();
    await button("上一页").click();
    await expect(row("a")).not.toBeChecked();
    await row("a").click();
    await expect(button("批量停用（0）")).toBeDisabled();
    await button("批量启用（2）").click();
    await expect(dialog).toContainText("各页共选中 2 人，将启用其中已停用的 2 人");
    await dialog.getByRole("button", { name: "确认启用" }).click();
    await expect(clear).toBeHidden();
    await expect(page.getByRole("row").filter({ has: row("a") })).toContainText("正常");
    expect(await readStatuses()).toEqual([false, true, false, false, false]);

    await header.click();
    await button("下一页").click();
    await expect(summary(2, 0)).toBeVisible();
    await clear.click();
    await button("上一页").click();
    await expect(row("a")).not.toBeChecked();
    await expect(row("b")).not.toBeChecked();
    await row("a").click();
    await button("总公司").click();
    await expect(page).toHaveURL(/deptId=/);
    await expect(clear).toBeHidden();
    await row("b").click();
    await page.getByPlaceholder("搜索用户名、姓名、邮箱或完整手机号…").fill(second!.username);
    await expect(page).toHaveURL(new RegExp("keyword=" + second!.username));
    await expect(clear).toBeHidden();
    await row("b").click();
    await page.reload();
    await waitForTableReady(page);
    await expect(row("b")).not.toBeChecked();
    await expect(clear).toBeHidden();
    expect(requests).toHaveLength(3);
    expect(requests[2]).toEqual({ banned: false, userIds: [fourth!.id, first!.id] });

    await page.goto(
      `/system/users?keyword=${ns.prefix}&status=active&page=2&pageSize=3&sortBy=username&sortOrder=asc`,
    );
    await row("e").click();
    await button("批量停用（1）").click();
    await dialog.getByRole("button", { name: "确认停用" }).click();
    await expect(row("a")).toBeVisible();
    await expect(row("e")).toHaveCount(0);
    await expect(clear).toBeHidden();
    expect(new URL(page.url()).searchParams.has("page")).toBe(false);
    expect(new URL(page.url()).searchParams.get("status")).toBe("active");
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});

test("普通管理员全选本页时跳过本人和受保护的超级管理员", async ({ page }) => {
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  try {
    await expect(
      await page.request.post("/api/auth/sign-in", {
        data: { username: E2E_CONFIG.adminUsername, password: E2E_CONFIG.adminPassword },
      }),
    ).toBeOK();
    const role = await page.request.post("/api/roles", {
      data: {
        code: ns.roleCode,
        name: ns.roleName,
        dataScope: "ALL",
        permissionCodes: [
          "system:user:list",
          "system:user:update",
          "system:dept:list",
          "system:role:list",
        ],
      },
    });
    expect(role.status()).toBe(201);
    const createdRole = (await role.json()) as { id: number; code: string };
    fixtures.trackRole(createdRole);
    await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
      roleIds: [createdRole.id],
    });
    await fixtures.provisionUser({
      username: ns.userBUsername,
      name: ns.userBName,
      email: ns.userBEmail,
      password: ns.userPassword,
    });
    await expect(await page.request.post("/api/auth/sign-out")).toBeOK();
    await expect(
      await page.request.post("/api/auth/sign-in", {
        data: { username: ns.userAUsername, password: ns.userPassword },
      }),
    ).toBeOK();

    const row = (username: string) =>
      page.getByRole("checkbox", { name: `选择用户「${username}」`, exact: true });
    const header = page.getByRole("checkbox", { name: "全选本页可选行" });
    await page.goto("/system/users?keyword=" + E2E_CONFIG.adminUsername);
    await waitForTableReady(page);
    await expect(row(E2E_CONFIG.adminUsername)).toBeDisabled();
    await page.goto("/system/users?keyword=" + ns.prefix);
    await waitForTableReady(page);
    await expect(row(ns.userAUsername)).toBeDisabled();
    await expect(row(ns.userBUsername)).toBeEnabled();
    await header.click();
    await expect(header).toBeChecked();
    await expect(row(ns.userAUsername)).not.toBeChecked();
    await expect(row(ns.userBUsername)).toBeChecked();
    await expect(page.getByText("共选中 1 项，本页 1 项")).toBeVisible();
    await expect(page.getByRole("button", { name: "批量停用（1）" })).toBeEnabled();
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});
