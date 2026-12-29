import { expect, test } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2E_ZH_CN,
  E2EAdminFixtures,
  signIn,
} from "../helpers/fixtures";
import { deleteTestNotice, noticeInbox } from "../helpers/notices";

test("公告更正前先撤回，重发后原读者须重新确认", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  const reader = await browser.newPage({ baseURL: E2E_CONFIG.baseURL, ...E2E_ZH_CN });
  const title = "放假通知 " + ns.suffix;
  const original = "1 月 1 日放假";
  const correction = "1 月 2 日放假";
  const emptyList = page.locator('[data-slot="data-table-empty-row"]').getByText(/^暂无数据/u);
  const row = page.getByRole("row").filter({ hasText: title });
  const button = (name: string) => row.getByRole("button", { name, exact: true });
  const confirm = page.getByRole("alertdialog");
  const preview = page.getByRole("dialog", { name: title, exact: true });
  const { card, expectUnread } = noticeInbox(reader);
  const entry = card.getByText(title, { exact: true });
  const detail = reader.getByRole("dialog", { name: title, exact: true });
  const impact = { 发布: "所有登录用户", 撤回: "所有人的收件箱", 重新发布: "重新变为未读" };
  let noticeId: number | undefined;
  try {
    await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
    });
    await signIn(page.request);
    await signIn(reader.request, ns.userAUsername, ns.userPassword);
    const inbox = await reader.request.get("/api/notices/inbox");
    await expect(inbox).toBeOK();
    const initial = ((await inbox.json()) as { unreadCount: number }).unreadCount;
    const connected = reader.waitForResponse(
      (res) => res.url().endsWith("/api/events/stream") && res.ok(),
    );
    await reader.goto("/");
    await connected;
    await expectUnread(initial);
    await page.goto("/system/notices?keyword=" + ns.suffix);
    await expect(emptyList).toBeVisible();
    await page.getByRole("button", { name: "新增公告", exact: true }).click();
    const draft = page.getByRole("dialog", { name: "起草通知公告" });
    await draft.getByRole("textbox", { name: "标题", exact: true }).fill(title);
    await draft.getByRole("textbox", { name: "公告正文富文本编辑器" }).fill(original);
    const created = page.waitForResponse(
      (res) => new URL(res.url()).pathname === "/api/notices" && res.request().method() === "POST",
    );
    await draft.getByRole("button", { name: "保存为草稿" }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const createdNotice = (await response.json()) as { id: number; createdByName: string };
    noticeId = createdNotice.id;
    const rowLabel = `${title} (#${noticeId})`;
    const action = (name: string) => button(`${name} ${rowLabel}`);
    const menu = button(`${rowLabel} 的操作`);
    const decide = async (label: keyof typeof impact, approve: boolean) => {
      await action(label).click();
      await expect(confirm).toContainText(title);
      await expect(confirm).toContainText(impact[label]);
      await confirm.getByRole("button", { name: approve ? label : "取消", exact: true }).click();
      await expect(confirm).toBeHidden();
    };
    const author = createdNotice.createdByName;
    const expectPublication = async () => {
      await expect(row).toContainText("发布人：" + author);
      await expect(detail.getByText("发布人：" + author, { exact: true })).toBeVisible();
      const time = detail.getByText(/^发布时间：/u);
      await expect(time).toHaveText(/^发布时间：.*\d/u);
      const timestamp = (await time.innerText()).slice("发布时间：".length);
      await expect(row).toContainText(timestamp);
      return timestamp;
    };
    await expect(row.getByText("草稿", { exact: true })).toBeVisible();
    await button(rowLabel).click();
    await expect(preview.getByText(original)).toBeVisible();
    await expect(preview).toContainText("创建人：" + author);
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
    await expect(action("发布")).toBeVisible();
    await decide("发布", false);
    await expect(entry).toHaveCount(0);
    await expectUnread(initial);

    await decide("发布", true);
    await expect(row.getByRole("cell", { name: "已读人数 0 人", exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: /^编辑(?: |$)/ })).toHaveCount(0);
    await expect(action("撤回")).toBeVisible();
    await menu.click();
    await expect(page.getByRole("menuitem", { name: "已读详情" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "已读详情" }).click();
    const receipts = page.getByRole("dialog", { name: "已读详情", exact: true });
    await expect(receipts).toContainText(title);
    await expect(receipts).toContainText("本次发布暂无人员已读");
    await page.keyboard.press("Escape");
    await expect(receipts).toBeHidden();
    await expectUnread(initial + 1);
    await entry.click();
    await expect(detail.getByText(original)).toBeVisible();
    const firstPublishedAt = await expectPublication();
    await expectUnread(initial + 1);
    await detail.getByRole("button", { name: "标记为已读" }).click();
    const readAt = detail.getByText(/^已读时间：/u);
    await expect(readAt).toBeVisible();
    const firstRead = (await readAt.innerText()).replace(/^已读时间：/u, "");
    await expectUnread(initial);
    await page.reload();
    await button(`1 人 · ${rowLabel}`).click();
    await expect(receipts.getByText(ns.userAName, { exact: true })).toBeVisible();
    await expect(receipts).toContainText(firstRead);
    await page.keyboard.press("Escape");
    await expect(receipts).toBeHidden();

    await decide("撤回", false);
    await expect(detail).toBeVisible();
    await decide("撤回", true);
    await expect(detail).toBeHidden();
    await expect(entry).toHaveCount(0);
    await expectUnread(initial);
    await page.goto("/system/notices?status=revoked&keyword=" + ns.suffix);
    await expect(row.getByText("已撤回", { exact: true })).toBeVisible();
    await expect(row).toContainText("撤回人：" + author);
    await expect(row).toContainText(firstPublishedAt);
    await expect(row).toContainText("发布人：" + author);
    await action("编辑").click();
    const editor = page.getByRole("dialog", { name: "编辑通知公告" });
    await editor.getByRole("textbox", { name: "公告正文富文本编辑器" }).fill(correction);
    await editor.getByRole("button", { name: "保存修改" }).click();
    await expect(editor).toBeHidden();
    await expect(row.getByText("已撤回", { exact: true })).toBeVisible();
    await button(rowLabel).click();
    await expect(preview.getByText(correction)).toBeVisible();
    await expect(preview).toContainText("发布时间：" + firstPublishedAt);
    await expect(preview).toContainText("撤回人：" + author);
    await expect(preview.getByText(/^撤回时间：.*\d/u)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
    await expect(entry).toHaveCount(0);

    await decide("重新发布", false);
    await expectUnread(initial);
    await expect(entry).toHaveCount(0);
    await decide("重新发布", true);
    await expect(row).toHaveCount(0);
    await page.goto("/system/notices?keyword=" + ns.suffix);
    await button(`0 人 · ${rowLabel}`).click();
    await expect(receipts).toContainText("本次发布暂无人员已读");
    await expect(receipts.getByText(ns.userAName, { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(receipts).toBeHidden();
    await expectUnread(initial + 1);
    await entry.click();
    await expect(detail.getByText(correction)).toBeVisible();
    await expectPublication();
    await expect(row).not.toContainText("撤回人：");
    await expect(detail.getByText(original)).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "标记为已读" })).toBeVisible();

    await decide("撤回", true);
    await expect(detail).toBeHidden();
    await expect(entry).toHaveCount(0);
    await expectUnread(initial);
    await menu.click();
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    await confirm.getByRole("button", { name: "确认删除" }).click();
    await expect(row).toHaveCount(0);
    await Promise.all([page.reload(), reader.reload()]);
    await expect(emptyList).toBeVisible();
    await expect(row).toHaveCount(0);
    await expectUnread(initial);
    await expect(entry).toHaveCount(0);
    expect((await page.request.get("/api/notices/" + noticeId)).status()).toBe(404);
    noticeId = undefined;
  } finally {
    try {
      if (noticeId !== undefined) await deleteTestNotice(page.request, noticeId);
    } finally {
      await reader.close();
      await fixtures.cleanup();
      await fixtures.dispose();
    }
  }
});
