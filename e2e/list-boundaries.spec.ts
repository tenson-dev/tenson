import { type APIRequestContext, expect, test } from "@playwright/test";

import { createRunNamespace, E2E_CONFIG, E2E_ZH_CN, E2EAdminFixtures } from "./helpers/fixtures";

async function signIn(
  request: APIRequestContext,
  username = E2E_CONFIG.adminUsername,
  password = E2E_CONFIG.adminPassword,
) {
  await expect(await request.post("/api/auth/sign-in", { data: { username, password } })).toBeOK();
}

test("指定第二页的字典时只加载该字典，并在编辑时使用同一字典项", async ({ page }) => {
  await signIn(page.request);
  const response = await page.request.get("/api/dictionaries", {
    params: { keyword: "sys_notice_type" },
  });
  const {
    items: [target],
  } = (await response.json()) as {
    items: { id: number; code: string; name: string; translations: Record<string, string> }[];
  };
  if (!target) throw new Error("Missing sys_notice_type in the E2E seed");
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/dictionaries\/\d+\/items$/.test(path)) requests.push(path);
  });
  // Keep the real detail endpoint and put its parent just beyond the first page of the directory.
  const types = Array.from({ length: 100 }, (_, index) => ({
    ...target,
    id: 10000 + index,
    code: "extra_" + index,
    name: "测试类型" + index,
    translations: {},
  }));
  types.push(target);
  await page.route(/\/api\/dictionaries\?/, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const current = Number(params.get("page"));
    const size = Number(params.get("pageSize"));
    await route.fulfill({
      json: {
        items: types.slice((current - 1) * size, current * size),
        total: types.length,
        page: current,
        pageSize: size,
      },
    });
  });
  await page.goto("/system/dictionaries?typeId=" + target.id);
  await expect(
    page.locator("button[aria-current=true]").filter({ hasText: target.code }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: target.name, exact: true })).toBeVisible();
  const item = page.getByRole("row").filter({ hasText: "announcement" });
  await item.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page.locator("#dict-item-value")).toHaveValue("announcement");
  await expect(page.locator("#dict-item-value")).toBeDisabled();
  expect(new Set(requests)).toEqual(new Set(["/api/dictionaries/" + target.id + "/items"]));
});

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
    const edit = page
      .getByRole("row")
      .filter({ hasText: ns.userAUsername })
      .getByRole("button", { name: "编辑" });
    await expect(edit).toBeVisible();
    await page.getByRole("button", { name: "新增用户", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const choice = dialog.getByRole("checkbox", { name: role.name, exact: true });
    await choice.click();
    await expect(choice).toBeChecked();
    await page.keyboard.press("Escape");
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

async function deleteTestNotice(request: APIRequestContext, id: number) {
  const path = "/api/notices/" + id;
  const current = await request.get(path);
  await expect(current).toBeOK();
  let notice = (await current.json()) as { status: string; updatedAt: string };
  if (notice.status === "published") {
    const revoked = await request.post(path + "/revoke", {
      params: { expectedUpdatedAt: notice.updatedAt },
    });
    await expect(revoked).toBeOK();
    notice = (await revoked.json()) as typeof notice;
  }
  await expect(
    await request.delete(path, { params: { expectedUpdatedAt: notice.updatedAt } }),
  ).toBeOK();
}

test("公告起草人只看到可用操作，过期编辑会提示并刷新列表", async ({ page, request }) => {
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  let noticeId: number | undefined;
  try {
    await signIn(request);
    const roleResponse = await request.post("/api/roles", {
      data: {
        name: ns.roleName,
        code: ns.roleCode,
        dataScope: "SELF",
        permissionCodes: ["system:notice:list", "system:notice:create", "system:notice:update"],
      },
    });
    await expect(roleResponse).toBeOK();
    const role = (await roleResponse.json()) as { id: number; code: string };
    fixtures.trackRole(role);
    await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
      roleIds: [role.id],
    });
    await signIn(page.request, ns.userAUsername, ns.userPassword);
    const draft = await page.request.post("/api/notices", {
      data: {
        title: ns.prefix + " 初稿",
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "公告正文" }] }],
        },
      },
    });
    await expect(draft).toBeOK();
    const created = (await draft.json()) as { id: number; updatedAt: string };
    noticeId = created.id;
    const path = "/api/notices/" + noticeId;
    const connected = page.waitForResponse((r) => r.url().endsWith("/api/events/stream") && r.ok());
    await page.goto("/system/notices?keyword=" + ns.prefix);
    await connected;
    const row = page.getByRole("row").filter({ hasText: ns.prefix });
    const stateActions = row.getByRole("button", { name: /^(发布|撤回|重新发布|删除)$/ });
    const menu = row.getByRole("button", { name: "行操作" });
    const edit = row.getByRole("button", { name: "编辑", exact: true });
    await expect(edit).toBeVisible();
    await expect(stateActions).toHaveCount(0);
    await expect(menu).toHaveCount(0);
    await edit.click();
    const editor = page.getByRole("dialog", { name: "编辑通知公告" });
    await editor.locator("#notice-title").fill(ns.prefix + " 旧页面改写");
    const title = ns.prefix + " 已更正";
    const update = await request.patch(path, {
      params: { expectedUpdatedAt: created.updatedAt },
      data: { title },
    });
    await expect(update).toBeOK();
    const edited = (await update.json()) as { updatedAt: string };
    await editor.getByRole("button", { name: "保存修改" }).click();
    await expect(page.getByText(/通知公告已更改/).first()).toBeVisible();
    await editor.getByRole("button", { name: "取消" }).click();
    await expect(row.getByRole("button", { name: title })).toBeVisible();

    const publish = await request.post(path + "/publish", {
      params: { expectedUpdatedAt: edited.updatedAt },
    });
    await expect(publish).toBeOK();
    const published = (await publish.json()) as { updatedAt: string };
    await expect(row.getByRole("button", { name: "查看", exact: true })).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(stateActions).toHaveCount(0);

    await expect(
      await request.post(path + "/revoke", { params: { expectedUpdatedAt: published.updatedAt } }),
    ).toBeOK();
    await expect(row.getByText("已撤回", { exact: true })).toBeVisible();
    await expect(edit).toBeVisible();
    await expect(stateActions).toHaveCount(0);
    await expect(menu).toHaveCount(0);
  } finally {
    if (noticeId !== undefined) await deleteTestNotice(request, noticeId);
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});

test("新建公告使用公告类型字典的有效默认项", async ({ page }) => {
  await signIn(page.request);
  await page.route("**/api/dictionaries/by-code/sys_notice_type", async (route) => {
    const response = await route.fetch();
    const data = (await response.json()) as { items: { value: string; isDefault: boolean }[] };
    for (const item of data.items) item.isDefault = item.value === "announcement";
    await route.fulfill({ response, json: data });
  });
  await page.goto("/system/notices");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toBeVisible();
  await page.getByRole("button", { name: "新增公告", exact: true }).click();
  const type = page.locator("#notice-type");
  await expect(type).toHaveText("公告");
  await type.click();
  await page.getByRole("option", { name: "通知", exact: true }).click();
  await expect(type).toHaveText("通知");
});

test("失效页码回到最后一页并保留关键词和每页条数", async ({ page }) => {
  await signIn(page.request);
  await page.goto("/system/roles?keyword=super_admin&pageSize=10&page=2");
  await expect(page.locator("tbody")).toContainText("super_admin");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toContainText(
    "共 1 条",
  );
  const params = new URL(page.url()).searchParams;
  expect(params.has("page")).toBe(false);
  expect(params.get("pageSize")).toBe("10");
  expect(params.get("keyword")).toBe("super_admin");
});

test("接收人标记末页已读后可继续阅读，撤回会同步关闭详情并刷新未读数", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  const publisher = await browser.newPage({ baseURL: E2E_CONFIG.baseURL, ...E2E_ZH_CN });
  const request = publisher.request;
  const ids: number[] = [];
  try {
    await signIn(request);
    await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
    });
    await signIn(page.request, ns.userAUsername, ns.userPassword);
    const publish = async (title: string) => {
      const created = await request.post("/api/notices", {
        data: {
          title,
          noticeType: "notice",
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "公告正文" }] }],
          },
        },
      });
      await expect(created).toBeOK();
      const { id, updatedAt } = (await created.json()) as { id: number; updatedAt: string };
      ids.push(id);
      await expect(
        await request.post("/api/notices/" + id + "/publish", {
          params: { expectedUpdatedAt: updatedAt },
        }),
      ).toBeOK();
    };

    const initial = (await (await page.request.get("/api/notices/inbox")).json()) as {
      unreadCount: number;
    };
    // Leave exactly one unread Notice on the final page, even with seeded Notices.
    const count = 7 - (initial.unreadCount % 6);
    for (let index = 0; index < count; index++) await publish(ns.prefix + "_" + index);
    const connected = page.waitForResponse((r) => r.url().endsWith("/api/events/stream") && r.ok());
    await page.goto("/");
    await connected;
    const card = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "通知公告中心" }) });
    const badge = page.getByTestId("notice-unread-badge");
    const total = initial.unreadCount + count;
    await expect(card.getByText(total + " 条未读", { exact: true })).toBeVisible();
    await card.getByText("仅看未读", { exact: true }).click();
    for (let index = 1; index <= Math.floor(total / 6); index++) {
      await card.getByRole("button", { name: "下一页" }).click();
    }
    await expect(card.getByRole("listitem")).toHaveCount(1);
    await card.getByRole("button", { name: "标记已读" }).click();
    await expect(card.getByRole("listitem")).toHaveCount(6);
    await expect(card.getByText(total - 1 + " 条未读", { exact: true })).toBeVisible();

    await card.getByText("全部公告", { exact: true }).click();
    const title = ns.prefix + "_revoke";
    await publish(title);
    const entry = card.getByText(title, { exact: true });
    await entry.click();
    const reader = page.getByRole("dialog", { name: title });
    await expect(reader).toBeVisible();
    await publisher.goto("/system/notices?keyword=" + title);
    const row = publisher.getByRole("row").filter({ hasText: title });
    await row.getByRole("button", { name: "撤回", exact: true }).click();
    const confirmation = publisher.getByRole("alertdialog", { name: "撤回" });
    await expect(confirmation).toContainText(title);
    await confirmation.getByRole("button", { name: "撤回", exact: true }).click();
    await expect(reader).toBeHidden();
    await expect(entry).toHaveCount(0);
    await expect(card.getByText(total - 1 + " 条未读", { exact: true })).toBeVisible();
    await expect(badge).toHaveText(total - 1 > 99 ? "99+" : String(total - 1));
  } finally {
    for (const id of ids) await deleteTestNotice(request, id);
    await publisher.close();
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});

test("操作审计支持筛选 202 已受理", async ({ page }) => {
  await signIn(page.request);
  await page.goto("/logs/audit");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toBeVisible();
  await page.getByRole("button", { name: "状态码", exact: true }).first().click();
  const filtered = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.pathname === "/api/logs/audit" && url.searchParams.get("statusCode") === "202";
  });
  await page.getByText("202 已受理", { exact: true }).click();
  expect((await filtered).ok()).toBe(true);
  await expect(page).toHaveURL(/statusCode=202/);
});

test("导出抽屉显示服务端门槛，并能从 20 条失败记录翻到有效文件", async ({ page }) => {
  await signIn(page.request);
  const jobs = Array.from({ length: 21 }, (_, index) => {
    const completed = index === 20;
    return {
      id: 21 - index,
      bizType: "users",
      fileName: "用户列表" + (21 - index) + ".xlsx",
      status: completed ? "completed" : "failed",
      totalRows: 3,
      fileId: completed ? 1 : null,
      errorMessage: null,
      expiresAt: completed ? new Date(Date.now() + 3600000).toISOString() : null,
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    };
  });
  let total = 0;
  await page.route(/\/api\/exports\?/, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const current = Number(params.get("page"));
    const size = Number(params.get("pageSize"));
    await route.fulfill({
      json: {
        page: current,
        pageSize: size,
        total,
        activeCount: 0,
        syncExportMaxRows: 1,
        items: jobs.slice(0, total).slice((current - 1) * size, current * size),
      },
    });
  });
  const ready = page.waitForResponse(/\/api\/exports\?/);
  await page.goto("/");
  await ready;
  await page.getByRole("button", { name: "我的导出记录", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "我的导出记录" });
  await expect(drawer.getByText(/超过 1 条数据/)).toBeVisible();

  total = jobs.length;
  await drawer.getByRole("button", { name: "刷新导出记录" }).click();
  await expect(drawer.getByTestId("export-job-21")).toBeVisible();
  await drawer.getByRole("button", { name: "下一页" }).click();
  const oldest = drawer.getByTestId("export-job-1");
  await expect(oldest.getByRole("button", { name: "受控下载" })).toBeEnabled();
  await drawer.getByRole("button", { name: "上一页" }).click();
  await expect(drawer.getByTestId("export-job-21")).toBeVisible();
});

test("定时任务的操作列在各档密度下都保留按钮两侧的内边距", async ({ page }) => {
  await signIn(page.request);
  await page.setViewportSize({ width: 1200, height: 860 });
  // 两种状态的按钮文案长度不同，较宽的操作组不一定在第一行。
  const items = ["enabled", "paused"].map((status, index) => ({
    id: index + 1,
    name: `模拟任务 ${index + 1}`,
    jobGroup: "system",
    handlerKey: "cleanup",
    cronExpression: "0 2 * * *",
    retryAttempts: 3,
    updatedAt: "2026-01-01T00:00:00Z",
    status,
  }));
  await page.route("**/api/monitor/jobs?*", (route) =>
    route.fulfill({ json: { items, total: items.length } }),
  );
  await page.goto("/monitor/jobs");
  const table = page.getByRole("main").getByRole("table");
  const cells = table
    .locator("tbody td:last-child")
    .filter({ has: page.locator('button[aria-haspopup="menu"]') });
  await expect(cells).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);

  for (const density of ["default", "comfortable", "compact"]) {
    if (density !== "default") {
      await page.getByRole("button", { name: /视图设置|View settings|表示設定/ }).click();
      await page
        .getByRole("radio", {
          name: density === "comfortable" ? /宽松|Comfortable|ゆったり/ : /紧凑|Compact|コンパクト/,
        })
        .click();
      await page.keyboard.press("Escape");
    }
    await expect(table).toHaveAttribute("data-density", density);
    await expect
      .poll(() =>
        cells.evaluateAll((elements) =>
          elements.map((cell) => {
            const rect = cell.getBoundingClientRect();
            const style = getComputedStyle(cell);
            const buttons = cell.querySelectorAll("button");
            const first = cell.querySelector("button")!.getBoundingClientRect();
            const trigger = cell
              .querySelector('button[aria-haspopup="menu"]')!
              .getBoundingClientRect();
            return {
              count: buttons.length,
              fitsLeft: first.left >= rect.left + parseFloat(style.paddingLeft) - 0.5,
              fitsRight:
                Math.abs(rect.right - trigger.right - parseFloat(style.paddingRight)) < 0.5,
              sameLine: first.top === trigger.top,
            };
          }),
        ),
      )
      .toEqual(items.map(() => ({ count: 3, fitsLeft: true, fitsRight: true, sameLine: true })));
  }
});

test("任务分组和日志筛选使用完整的定时任务选项", async ({ page }) => {
  await signIn(page.request);
  const items = Array.from({ length: 105 }, (_, index) => ({
    id: 105 - index,
    name: "模拟任务" + String(105 - index).padStart(3, "0"),
    jobGroup: index < 100 ? "system" : "验收",
  }));
  await page.route("**/api/monitor/jobs/options", (route) => route.fulfill({ json: { items } }));
  await page.goto("/monitor/jobs");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toBeVisible();
  await page.getByRole("button", { name: "分组", exact: true }).click();
  await expect(page.getByRole("menuitemradio", { name: "验收" })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "default" })).toHaveCount(0);
  await page.goto("/monitor/job-logs");
  await expect(page.locator('[data-slot="data-table-pagination-summary"]')).toBeVisible();
  await page.locator("main").getByRole("button", { name: "定时任务", exact: true }).click();
  await page.getByPlaceholder("定时任务", { exact: true }).fill("模拟任务002");
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/monitor/job-logs" && url.searchParams.get("jobId") === "2";
  });
  await page.getByRole("option", { name: "模拟任务002" }).click();
  expect((await filtered).ok()).toBe(true);
  await expect(page).toHaveURL(/jobId=2/);
});
