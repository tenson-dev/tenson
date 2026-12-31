import { expect, test } from "@playwright/test";

import {
  createRunNamespace,
  E2E_CONFIG,
  E2E_ZH_CN,
  E2EAdminFixtures,
  signIn,
} from "../helpers/fixtures";
import { deleteTestNotice, noticeInbox } from "../helpers/notices";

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
      return id;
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
    const { openNotices, expectUnread } = noticeInbox(page);
    const total = initial.unreadCount + count;
    await expectUnread(total);
    const notices = await openNotices();
    await notices.getByText("仅看未读", { exact: true }).click();
    for (let index = 1; index <= Math.floor(total / 6); index++) {
      await notices.getByRole("button", { name: "下一页" }).click();
    }
    await expect(notices.getByRole("listitem")).toHaveCount(1);
    await notices.getByRole("button", { name: /^标记已读 / }).click();
    await expect(notices.getByRole("listitem")).toHaveCount(6);
    await expectUnread(total - 1);

    await notices.getByText("全部公告", { exact: true }).click();
    const title = ns.prefix + "_revoke";
    const noticeId = await publish(title);
    const entry = notices.getByText(title, { exact: true });
    await entry.click();
    const reader = page.getByRole("dialog", { name: title });
    await expect(reader).toBeVisible();
    await publisher.goto("/system/notices?keyword=" + title);
    const row = publisher.getByRole("row").filter({ hasText: title });
    await row.getByRole("button", { name: `撤回 ${title} (#${noticeId})`, exact: true }).click();
    const confirmation = publisher.getByRole("alertdialog", { name: "撤回" });
    await expect(confirmation).toContainText(title);
    await confirmation.getByRole("button", { name: "撤回", exact: true }).click();
    await expect(reader).toBeHidden();
    await expect(entry).toHaveCount(0);
    await expectUnread(total - 1);
  } finally {
    for (const id of ids) await deleteTestNotice(request, id);
    await publisher.close();
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});
