import { expect, test } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2EAdminFixtures,
  signIn,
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
    await checkbox(`选择用户「${E2E_CONFIG.adminUsername}」`).click();
    await expect(button("导出已选 1 条")).toBeEnabled();
    await expect(button("批量启用（0）")).toBeDisabled();
    await expect(button("批量停用（0）")).toBeDisabled();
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
    await button(`选择 总公司 (#${await fixtures.getRootDepartmentId()})`).click();
    await expect(page).toHaveURL(/deptId=/);
    await expect(clear).toBeHidden();
    await row("b").click();
    await page.getByRole("textbox", { name: "搜索用户名、姓名或邮箱" }).fill(second!.username);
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
    await expect(page.getByRole("button", { name: "导出筛选结果" })).toHaveCount(0);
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

for (const action of ["仅导出", "批量启用", "批量停用"] as const) {
  test(`普通管理员跨页选中本人、受保护用户和两名可操作用户后${action}`, async ({
    page,
    request,
  }) => {
    const ns = createRunNamespace();
    const fixtures = await E2EAdminFixtures.create(ns);
    try {
      await signIn(request);
      const roleResponse = await request.post("/api/roles", {
        data: {
          code: ns.roleCode,
          name: ns.roleName,
          dataScope: "ALL",
          permissionCodes: [
            "system:user:list",
            "system:dept:list",
            "system:role:list",
            "system:user:export",
            ...(action === "仅导出" ? [] : ["system:user:update"]),
          ],
        },
      });
      await expect(roleResponse).toBeOK();
      const role = (await roleResponse.json()) as { id: number; code: string };
      fixtures.trackRole(role);
      const keyword = E2E_CONFIG.adminUsername;
      const create = (suffix: string) =>
        fixtures.provisionUser({
          username: ns.prefix + "_" + suffix,
          name: keyword + " " + suffix,
          email: ns.prefix + "_" + suffix + "@e2e.example.test",
          password: ns.userPassword,
          roleIds: suffix === "self" ? [role.id] : [],
        });
      const self = await create("self");
      const active = await create("active");
      const disabled = await create("disabled");
      await expect(
        await request.post(`/api/users/${disabled.id}/status`, { data: { banned: true } }),
      ).toBeOK();
      await signIn(page.request, self.username, ns.userPassword);

      // 同一筛选可能还命中其他 User。只操作本次准备的三人和已有的 Super Admin。
      const filters = { keyword, sortBy: "username", sortOrder: "asc" };
      const list = await page.request.get("/api/users", { params: { ...filters, pageSize: 100 } });
      const { items } = (await list.json()) as { items: { username: string; id: string }[] };
      const targetNames = new Set([keyword, self.username, active.username, disabled.username]);
      const expected = items.filter((user) => targetNames.has(user.username));
      expect(expected).toHaveLength(4);
      await page.goto("/system/users?" + new URLSearchParams({ ...filters, pageSize: "2" }));
      await waitForTableReady(page);
      let currentPage = 0;
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      for (const user of expected) {
        const targetPage = Math.floor(items.indexOf(user) / 2);
        while (currentPage < targetPage) {
          await button("下一页").click();
          currentPage++;
          await expect(page.getByText(new RegExp(`^显示第 ${currentPage * 2 + 1}–`))).toBeVisible();
        }
        await page
          .getByRole("checkbox", { name: `选择用户「${user.username}」`, exact: true })
          .click();
      }
      const selected = button("导出已选 4 条");
      await expect(selected).toBeEnabled();
      if (action === "仅导出") {
        await expect(page.getByRole("button", { name: /^批量[启停]用/ })).toHaveCount(0);
        await selected.click();
        // 在确认期间由另一位管理员改名，让目标不再匹配原筛选。
        await expect(
          await request.patch(`/api/users/${active.id}`, { data: { name: ns.userBName } }),
        ).toBeOK();
        const [response] = await Promise.all([
          page.waitForResponse("**/api/users/export"),
          button("确认导出").click(),
        ]);
        expect(response.request().postDataJSON()).toEqual({
          filters,
          rows: { kind: "selected", ids: expected.map((user) => user.id) },
          columns: { kind: "standard" },
        });
        expect(response.status()).toBe(409);
        expect(await response.json()).toMatchObject({
          code: "CONFLICT",
          messageKey: "errors.exportSelectionChanged",
        });
        await expect(page.getByText(/已选记录发生变化，请重新选择后导出/).first()).toBeVisible();
        await expect(selected).toBeEnabled();
      } else {
        await expect(button("批量启用（1）")).toBeEnabled();
        await expect(button("批量停用（1）")).toBeEnabled();
        const banned = action === "批量停用";
        // 浏览器发出流式 Request 后，响应关联的请求可能已无法回读正文。转发前抓取原始提交。
        const submissions: unknown[] = [];
        await page.route("**/api/users/status", async (route) => {
          submissions.push(route.request().postDataJSON());
          await route.continue();
        });
        await button(action + "（1）").click();
        const [response] = await Promise.all([
          page.waitForResponse(
            (res) => res.url().endsWith("/api/users/status") && res.request().method() === "POST",
          ),
          button(banned ? "确认停用" : "确认启用").click(),
        ]);
        expect(submissions).toEqual([
          {
            banned,
            userIds: [banned ? active.id : disabled.id],
          },
        ]);
        expect(response.status()).toBe(200);
        expect(await response.json()).toEqual({ updatedCount: 1 });
        await expect(button("清空全部选择")).toHaveCount(0);
      }
    } finally {
      await fixtures.cleanup();
      await fixtures.dispose();
    }
  });
}

test("编辑取消保留选择，编辑或删除成功仅移除对应用户", async ({ page }) => {
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  try {
    await signIn(page.request);
    await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
    });
    await fixtures.provisionUser({
      username: ns.userBUsername,
      name: ns.userBName,
      email: ns.userBEmail,
      password: ns.userPassword,
    });
    await page.goto("/system/users?keyword=" + ns.prefix);
    await waitForTableReady(page);
    await page.getByRole("checkbox", { name: "全选本页可选行" }).click();
    const row = page.getByRole("row").filter({ hasText: ns.userAUsername });
    const edit = row.getByRole("button", { name: `编辑 ${ns.userAUsername}`, exact: true });
    await edit.click();
    const dialog = page.getByRole("dialog", { name: /编辑用户/ });
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(page.getByRole("button", { name: "导出已选 2 条" })).toBeVisible();
    await edit.click();
    await dialog.locator("#user-edit-name").fill(ns.userAName + "修改");
    await dialog.getByRole("button", { name: "保存修改" }).click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText(ns.userAName + "修改");
    await expect(row.getByRole("checkbox")).not.toBeChecked();
    const other = page.getByRole("checkbox", { name: `选择用户「${ns.userBUsername}」` });
    await expect(other).toBeChecked();
    await row.getByRole("checkbox").click();
    await row.getByRole("button", { name: `${ns.userAUsername} 的操作`, exact: true }).click();
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    await page.getByRole("button", { name: "确认删除" }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByRole("button", { name: "导出已选 1 条" })).toBeVisible();
    await expect(other).toBeChecked();
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});
