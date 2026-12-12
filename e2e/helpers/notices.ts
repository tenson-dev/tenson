import { type APIRequestContext, expect, type Page } from "@playwright/test";

export function noticeInbox(page: Page) {
  const card = page
    .locator("section")
    .filter({ has: page.getByText("通知公告中心", { exact: true }) });
  const badge = page.getByTestId("notice-unread-badge");
  const expectUnread = async (count: number) => {
    await expect(
      card.getByText(count ? count + " 条未读" : "全部已读", { exact: true }),
    ).toBeVisible();
    if (count === 0) await expect(badge).toHaveCount(0);
    else await expect(badge).toHaveText(count > 99 ? "99+" : String(count));
  };
  return { card, expectUnread };
}

export async function deleteTestNotice(request: APIRequestContext, id: number) {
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
