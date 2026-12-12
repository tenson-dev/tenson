import { type APIResponse, expect, test } from "@playwright/test";

import { createRunNamespace, E2E_CONFIG, E2E_ZH_CN, E2EAdminFixtures } from "./helpers/fixtures";

interface Notice {
  id: number;
  title: string;
  status: string;
  updatedAt: string;
}

function content(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

test("撤回末页唯一未读公告时回到有效页，快速重发只显示本轮正文", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  const publisher = await browser.newPage({ baseURL: E2E_CONFIG.baseURL, ...E2E_ZH_CN });
  const request = publisher.request;
  const notices = new Map<number, Notice>();
  const save = async (response: APIResponse) => {
    await expect(response).toBeOK();
    const notice = (await response.json()) as Notice;
    notices.set(notice.id, notice);
    return notice;
  };
  const change = async (notice: Notice, action: "publish" | "revoke") =>
    save(
      await request.post(`/api/notices/${notice.id}/${action}`, {
        params: { expectedUpdatedAt: notice.updatedAt },
      }),
    );
  const publish = async (title: string) => {
    const draft = await save(
      await request.post("/api/notices", {
        data: { title, content: content("1 月 1 日放假") },
      }),
    );
    return change(draft, "publish");
  };
  const card = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "通知公告中心" }) });
  const checkUnread = async (count: number) => {
    await expect(
      card.getByText(count ? count + " 条未读" : "全部已读", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: count ? `通知公告（${count} 条未读）` : "通知公告",
        exact: true,
      }),
    ).toBeVisible();
  };
  try {
    await expect(
      await request.post("/api/auth/sign-in", {
        data: { username: E2E_CONFIG.adminUsername, password: E2E_CONFIG.adminPassword },
      }),
    ).toBeOK();
    await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      password: ns.userPassword,
    });
    await expect(
      await page.request.post("/api/auth/sign-in", {
        data: { username: ns.userAUsername, password: ns.userPassword },
      }),
    ).toBeOK();
    await publisher.goto("/system/notices?keyword=" + ns.prefix);
    // Give this temporary reader a clean unread page even when the test database contains other Notices.
    const unread = await page.request.get("/api/notices/inbox?unreadOnly=true&pageSize=100");
    await expect(unread).toBeOK();
    const initial = (await unread.json()) as { items: { id: number; publicationNumber: number }[] };
    for (const { id, publicationNumber } of initial.items) {
      await expect(
        await page.request.post(`/api/notices/inbox/${id}/read`, { data: { publicationNumber } }),
      ).toBeOK();
    }

    const last = await publish(ns.prefix + "_last");
    const other = await publish(ns.prefix + "_other");
    const remaining: Notice[] = [];
    for (let index = 0; index < 4; index++) remaining.push(await publish(ns.prefix + "_" + index));
    const connected = page.waitForResponse(
      (response) => response.url().endsWith("/api/events/stream") && response.ok(),
    );
    await page.goto("/");
    await connected;
    await checkUnread(6);
    const holiday = await publish(ns.prefix + "_holiday");
    await checkUnread(7);
    await expect(card.getByText(holiday.title, { exact: true })).toBeVisible();
    await card.getByText("仅看未读", { exact: true }).click();
    await expect(card.getByText(holiday.title, { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "下一页" }).click();
    await expect(card.getByRole("listitem")).toHaveCount(1);
    await card.getByText(last.title, { exact: true }).click();
    const lastDetail = page.getByRole("dialog", { name: last.title });
    await expect(lastDetail).toBeVisible();
    const withdrawnLast = await change(last, "revoke");
    await expect(lastDetail).toBeHidden();
    await checkUnread(6);
    await expect(card.getByRole("listitem")).toHaveCount(6);
    await expect(card.getByRole("button", { name: "下一页" })).toHaveCount(0);

    // Page 2 was empty just before the correction. It must become reachable again on republication.
    const returned = await change(withdrawnLast, "publish");
    await checkUnread(7);
    await card.getByRole("button", { name: "下一页" }).click();
    await expect(card.getByRole("listitem")).toHaveCount(1);
    await expect(card.getByText(other.title, { exact: true })).toBeVisible();
    await change(returned, "revoke");
    await checkUnread(6);
    await expect(card.getByRole("listitem")).toHaveCount(6);

    await card.getByText(holiday.title, { exact: true }).click();
    const detail = page.getByRole("dialog", { name: holiday.title });
    await expect(detail).toContainText("1 月 1 日放假");
    await detail.getByRole("button", { name: "标记为已读" }).click();
    await expect(detail.getByText("已读", { exact: true })).toBeVisible();
    await change(other, "revoke");
    await expect(card.getByText("4 条未读", { exact: true })).toBeVisible();
    await expect(detail).toContainText("1 月 1 日放假");
    const revoked = await change(holiday, "revoke");
    const edited = await save(
      await request.patch("/api/notices/" + holiday.id, {
        params: { expectedUpdatedAt: revoked.updatedAt },
        data: { content: content("1 月 2 日放假") },
      }),
    );
    const republished = await change(edited, "publish");
    await expect(detail).toBeHidden();
    await checkUnread(5);
    await page.getByRole("button", { name: "通知公告（5 条未读）" }).click();
    const bell = page.getByRole("dialog", { name: "通知公告", exact: true });
    await bell.getByText(holiday.title, { exact: true }).click();
    await expect(detail).toContainText("1 月 2 日放假");
    await expect(detail).not.toContainText("1 月 1 日放假");
    await change(republished, "revoke");
    await expect(detail).toBeHidden();
    await expect(bell.getByText("4 条未读", { exact: true })).toBeVisible();
    await expect(bell.getByText(holiday.title, { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    for (const notice of remaining) await change(notice, "revoke");
    await checkUnread(0);
    await expect(card.getByText("暂无未读通知公告")).toBeVisible();
  } finally {
    for (const notice of notices.values()) {
      const removable = notice.status === "published" ? await change(notice, "revoke") : notice;
      await expect(
        await request.delete("/api/notices/" + removable.id, {
          params: { expectedUpdatedAt: removable.updatedAt },
        }),
      ).toBeOK();
    }
    await publisher.close();
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});
