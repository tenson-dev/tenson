import { expect, type Page, test } from "@playwright/test";

import { createRunNamespace, E2EAdminFixtures, selectTab, signIn } from "./helpers/fixtures";

async function configureQuietHours(page: Page) {
  const connected = () =>
    page.waitForResponse((r) => r.url().endsWith("/api/events/stream") && r.ok());
  const preferences = page.waitForResponse((r) =>
    r.url().endsWith("/api/me/notification-preferences"),
  );
  await Promise.all([connected(), page.goto("/account?tab=notifications")]);
  const { timezone } = (await (await preferences).json()) as { timezone: string };
  // 静音按用户的时区判断，跨午夜时结束时间可以早于开始时间。
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  const now = Date.now();
  const start = clock.format(now - 3_600_000);
  const end = clock.format(now + 3_600_000);

  const email = page.getByRole("switch", { name: "全部邮件" });
  const exportEmail = page.getByRole("switch", { name: "导出结果 · 邮件" });
  await expect(email).toBeChecked();
  await email.click();
  await expect(exportEmail).toBeDisabled();
  await email.click();
  await expect(exportEmail).toBeEnabled();
  await expect(exportEmail).toBeChecked();
  await expect(page.getByRole("switch", { name: "导出结果 · 站内通知" })).toBeChecked();

  const quiet = page.getByRole("switch", { name: "每日静音" });
  const from = page.getByLabel(/^开始时间/u);
  const to = page.getByLabel(/^结束时间/u);
  await quiet.click();
  await from.fill(start);
  await to.fill(end);
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/me/notification-preferences") && r.request().method() === "PATCH",
  );
  await page.getByRole("button", { name: "保存通知偏好" }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByText("通知偏好已保存")).toBeVisible();
  await Promise.all([connected(), page.reload()]);
  await expect(quiet).toBeChecked();
  await expect(from).toHaveValue(start);
  await expect(to).toHaveValue(end);
}

test("每日静音期间实时收到导出通知，切换通知分区、筛选并全部标读，追踪延迟的邮件投递", async ({
  page,
  request,
}) => {
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  const domain = ns.suffix + ".example.test";
  const email = ns.userAUsername + "@" + domain;
  try {
    await signIn(request);
    const created = await request.post("/api/roles", {
      data: {
        code: ns.roleCode,
        name: ns.roleName,
        dataScope: "DEPT",
        permissionCodes: ["agent:chat", "system:user:export", "monitor:notification:list"],
      },
    });
    await expect(created).toBeOK();
    const role = (await created.json()) as { id: number; code: string };
    fixtures.trackRole(role);
    await fixtures.provisionUser({
      username: ns.userAUsername,
      name: ns.userAName,
      email,
      password: ns.userPassword,
      roleIds: [role.id],
    });
    await fixtures.provisionUser({
      username: ns.userBUsername,
      name: ns.userBName,
      email: ns.userBEmail,
      password: ns.userPassword,
    });
    await signIn(page.request, ns.userAUsername, ns.userPassword);
    await configureQuietHours(page);

    // 既有广播也计入铃铛。收到个人通知后、打开抽屉前，未读数应实时增加一条。
    const { unreadCount } = (await (await page.request.get("/api/notices/inbox")).json()) as {
      unreadCount: number;
    };
    const bell = page.getByRole("button", { name: /^通知中心/ });
    const originalLabel = unreadCount ? `通知中心（${unreadCount} 条待处理）` : "通知中心";
    await expect(bell).toHaveAccessibleName(originalLabel);
    const submitted = await page.request.post("/api/users/export", {
      data: {
        filters: { keyword: ns.prefix },
        rows: { kind: "filtered" },
        columns: { kind: "standard" },
      },
    });
    expect(submitted.status()).toBe(202);
    const { job } = (await submitted.json()) as { job: { fileName: string } };
    const title = `导出任务「${job.fileName}」已完成`;
    await expect(bell).toHaveAccessibleName(`通知中心（${unreadCount + 1} 条待处理）`);
    await expect(page.getByText(job.fileName)).toHaveCount(0);

    await bell.click();
    const center = page.getByRole("dialog", { name: "通知中心", exact: true });
    await selectTab(center.getByRole("tab", { name: "待审批", exact: true }));
    await expect(center.getByText("暂无待审批事项")).toBeVisible();
    await selectTab(center.getByRole("tab", { name: "公告", exact: true }));
    await expect(center.getByText("全部公告", { exact: true })).toBeVisible();
    await expect(center.getByText("仅看未读", { exact: true })).toBeVisible();
    await selectTab(center.getByRole("tab", { name: "通知", exact: true }));
    await expect(center.getByRole("button", { name: title })).toBeVisible();
    await center.getByRole("link", { name: "查看全部通知" }).click();

    await expect(page).toHaveURL((url) => url.pathname === "/notifications");
    await page.getByRole("button", { name: "阅读状态", exact: true }).click();
    const unread = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        url.pathname === "/api/notifications" && url.searchParams.get("readStatus") === "unread"
      );
    });
    await page.getByRole("menuitemradio", { name: "未读" }).click();
    expect((await unread).ok()).toBe(true);
    await expect(page).toHaveURL((url) => url.searchParams.get("status") === "unread");
    const item = page.getByRole("button", { name: title });
    await expect(item).toBeVisible();
    const marked = page.waitForResponse(
      (r) => r.url().endsWith("/api/notifications/read-all") && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "全部标为已读" }).click();
    expect((await marked).ok()).toBe(true);
    await expect(item).toBeHidden();
    await expect(page.getByText("共 0 条记录")).toBeVisible();
    await expect(bell).toHaveAccessibleName(originalLabel);

    await page.goto("/monitor/notifications");
    const filtered = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        url.pathname === "/api/monitor/notifications/deliveries" &&
        url.searchParams.get("keyword") === domain
      );
    });
    await page.getByRole("textbox", { name: "搜索 ID、脱敏地址或错误" }).fill(domain);
    const delivery = await (await filtered).json();
    const masked = "e***@" + domain;
    expect(delivery).toMatchObject({
      total: 1,
      items: [
        {
          channel: "email",
          topicKey: "task.export",
          eventType: "export.completed",
          status: "deferred",
          destinationMasked: masked,
          nextAttemptAt: expect.any(String),
        },
      ],
    });
    const row = page.getByRole("row").filter({ hasText: masked });
    for (const text of ["已延迟", "邮件", "导出结果", "export.completed"]) {
      await expect(row.getByText(text, { exact: true })).toBeVisible();
    }
    for (const privateValue of [
      email,
      job.fileName,
      "请在文件到期前前往「我的导出记录」下载。",
      "payloadEncrypted",
    ]) {
      expect(JSON.stringify(delivery)).not.toContain(privateValue);
      await expect(row).not.toContainText(privateValue);
    }
  } finally {
    try {
      await fixtures.cleanup();
    } finally {
      await fixtures.dispose();
    }
  }
});
