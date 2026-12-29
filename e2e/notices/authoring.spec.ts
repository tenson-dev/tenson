import { expect, test } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2EAdminFixtures,
  loginViaUI,
  signIn,
  waitForTableReady,
} from "../helpers/fixtures";
import { deleteTestNotice } from "../helpers/notices";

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
    await page.getByRole("button", { name: `预览 ${title} (#${id})`, exact: true }).click();
    await expect(page.getByRole("dialog", { name: title }).getByText(body)).toBeVisible();
  } finally {
    await expect(
      await page.request.delete(`/api/notices/${id}`, { params: { expectedUpdatedAt: updatedAt } }),
    ).toBeOK();
  }
});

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
    const stateActions = row.getByRole("button", { name: /^(发布|撤回|重新发布|删除)(?: |$)/ });
    const menu = row.locator('button[aria-haspopup="menu"]');
    const edit = row.getByRole("button", { name: /^编辑(?: |$)/ });
    await expect(edit).toHaveAccessibleName(`编辑 ${ns.prefix} 初稿 (#${noticeId})`);
    await expect(edit).toBeVisible();
    await expect(stateActions).toHaveCount(0);
    await expect(menu).toHaveCount(0);
    await edit.click();
    const editor = page.getByRole("dialog", { name: "编辑通知公告" });
    await editor
      .getByRole("textbox", { name: "标题", exact: true })
      .fill(ns.prefix + " 旧页面改写");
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
    await expect(
      row.getByRole("button", { name: `预览 ${title} (#${noticeId})`, exact: true }),
    ).toBeVisible();

    const publish = await request.post(path + "/publish", {
      params: { expectedUpdatedAt: edited.updatedAt },
    });
    await expect(publish).toBeOK();
    const published = (await publish.json()) as { updatedAt: string };
    await expect(
      row.getByRole("button", { name: `查看 ${title} (#${noticeId})`, exact: true }),
    ).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(stateActions).toHaveCount(0);

    await expect(
      await request.post(path + "/revoke", { params: { expectedUpdatedAt: published.updatedAt } }),
    ).toBeOK();
    await expect(row.getByText("已撤回", { exact: true })).toBeVisible();
    await expect(edit).toHaveAccessibleName(`编辑 ${title} (#${noticeId})`);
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
  await waitForTableReady(page);
  await page.getByRole("button", { name: "新增公告", exact: true }).click();
  const type = page.locator("#notice-type");
  await expect(type).toHaveText("公告");
  await type.click();
  await page.getByRole("option", { name: "通知", exact: true }).click();
  await expect(type).toHaveText("通知");
});
