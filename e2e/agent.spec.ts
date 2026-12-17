import { expect, type Page, test } from "@playwright/test";

import { createRunNamespace, E2EAdminFixtures, E2E_CONFIG, loginViaUI } from "./helpers/fixtures";
import { readExportWorkbook } from "./helpers/workbook";

const chat = "/api/agents/copilot/chat";

async function openPalette(page: Page) {
  await loginViaUI(page, {
    username: E2E_CONFIG.adminUsername,
    password: E2E_CONFIG.adminPassword,
  });
  await page.getByRole("button", { name: "快捷搜索菜单" }).click();
  const palette = page.getByRole("dialog", { name: "全局快捷搜索" });
  await expect(palette.getByRole("option", { name: "个人中心", exact: true })).toBeVisible();
  return palette.getByRole("option", { name: "打开 AI 副驾驶" });
}

if (process.env.AI_ENABLED !== "true") {
  test("AI disabled: the command palette and API expose no Copilot", async ({ page }) => {
    await expect(await openPalette(page)).toHaveCount(0);
    expect((await page.request.get(chat)).status()).toBe(404);
    expect((await page.request.post(chat, { data: {} })).status()).toBe(404);
    expect((await page.request.get("/api/agents/copilot/threads")).status()).toBe(404);
  });
} else {
  test("Copilot exports a Department report, restores history and links the approved User change to its Audit Log", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const ns = createRunNamespace();
    const fixtures = await E2EAdminFixtures.create(ns);
    try {
      const user = await fixtures.provisionUser({
        username: ns.userAUsername,
        name: ns.userAName,
        email: ns.userAEmail,
        password: ns.userPassword,
      });
      const target = await fixtures.provisionUser({
        username: ns.userBUsername,
        name: ns.userBName,
        email: ns.userBEmail,
        password: ns.userPassword,
      });
      const entry = await openPalette(page);
      const created = await page.request.post("/api/departments", {
        data: { name: ns.deptAName, parentId: await fixtures.getRootDepartmentId() },
      });
      await expect(created).toBeOK();
      const department = await created.json();
      fixtures.trackDepartment(department);
      await expect(
        await page.request.patch(`/api/users/${user.id}`, { data: { deptId: department.id } }),
      ).toBeOK();
      async function setBanned(id: string, banned: boolean) {
        await expect(
          await page.request.post(`/api/users/${id}/status`, { data: { banned } }),
        ).toBeOK();
      }
      await setBanned(user.id, true);
      await setBanned(target.id, true); // Same status, outside the requested Department.
      await entry.click();
      const panel = page.getByRole("dialog", { name: "AI 副驾驶" });
      await panel.getByRole("button", { name: "新对话" }).click();
      async function send(text: string) {
        await panel.getByRole("textbox", { name: "消息" }).fill(text);
        await panel.getByRole("button", { name: "发送", exact: true }).click();
      }
      const prompt = `按部门合规规范查近 7 天已封禁用户并导出 Excel，部门编号 ${department.id}`;
      await send(prompt);
      const download = panel.getByRole("button", { name: "受控下载" });
      await expect(download).toBeEnabled({ timeout: 20_000 });
      function chatGet(parameter: "threadId" | "runId") {
        return page.waitForResponse(
          (res) => {
            const url = new URL(res.url());
            return (
              res.request().method() === "GET" &&
              url.pathname === chat &&
              url.searchParams.has(parameter)
            );
          },
          { timeout: 10_000 },
        );
      }
      const [snapshot, stream] = await Promise.all([
        chatGet("threadId"),
        chatGet("runId"),
        page.reload(),
      ]);
      expect(snapshot.status()).toBe(200);
      expect(stream.status()).toBe(200);
      const cursor = new URL(stream.url()).searchParams;
      expect(
        cursor.has("offset") || (await stream.request().headerValue("last-event-id")) !== null,
      ).toBe(true);
      expect(await snapshot.json()).toMatchObject({ activeRun: { runId: cursor.get("runId") } });
      await expect(panel.getByText(prompt)).toBeVisible();
      const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
      const { rows } = await readExportWorkbook(file);
      expect(rows.map(([name, dept]) => [name, dept])).toEqual([[ns.userAName, ns.deptAName]]);
      await expect(panel.getByText("部门合规报告：已查到 1 人")).toBeVisible();
      await setBanned(target.id, false);

      await send(`处理异常用户 @${target.username}`);
      await panel.getByRole("combobox", { name: "目标状态" }).click();
      await page.getByRole("option", { name: "停用" }).click();
      await panel.getByRole("button", { name: "继续" }).click();
      await expect(panel.getByText(`用户: @${target.username}`)).toBeVisible();
      const approval = await panel.getByText(/^审批编号：/).innerText();
      const interruptId = approval.slice("审批编号：".length);
      expect(interruptId).not.toBe("");
      const readTarget = async () => (await page.request.get(`/api/users/${target.id}`)).json();
      await expect(readTarget()).resolves.toMatchObject({ banned: false });
      await panel.getByRole("button", { name: "批准变更" }).click();
      const link = panel.getByRole("link", { name: approval });
      await expect(link).toBeVisible();
      await expect(readTarget()).resolves.toMatchObject({ banned: true });
      await link.click();
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === "/logs/audit" &&
          url.searchParams.get("interruptId") === interruptId &&
          url.searchParams.get("actorType") === "agent",
      );
      await page.keyboard.press("Escape");
      const row = page.getByRole("row").filter({ hasText: interruptId });
      await expect(row.getByText("助手", { exact: true })).toBeVisible();
    } finally {
      await fixtures.cleanup();
      await fixtures.dispose();
    }
  });
}
