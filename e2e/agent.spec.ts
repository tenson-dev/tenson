import { expect, type Page, test } from "@playwright/test";

import {
  createRunNamespace,
  E2EAdminFixtures,
  E2E_CONFIG,
  loginViaUI,
  signIn,
} from "./helpers/fixtures";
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
    expect((await page.request.get("/api/agents/models")).status()).toBe(404);
    expect((await page.request.get(chat)).status()).toBe(404);
    expect((await page.request.post(chat, { data: {} })).status()).toBe(404);
    expect((await page.request.get("/api/agents/copilot/threads")).status()).toBe(404);
    const files = `/api/agents/copilot/threads/${crypto.randomUUID()}/attachments`;
    expect((await page.request.get(`${files}/capabilities`)).status()).toBe(404);
    expect((await page.request.get(`${files}/candidates`)).status()).toBe(404);
    expect((await page.request.get(`${files}/candidates/1/preview-url`)).status()).toBe(404);
    const selection = await page.request.post(`${files}/candidates/check`, {
      data: { attachmentIds: [1] },
    });
    expect(selection.status()).toBe(404);
    const upload = await page.request.post(`${files}/presign-upload`, {
      data: { fileName: "internal.txt", mimeType: "text/plain", sizeBytes: 5 },
    });
    expect(upload.status()).toBe(404);
  });
} else {
  test("Model management reuses a write-only connection and retains it until the last model is deleted", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { prefix } = createRunNamespace();
    const path = "/api/agents/models";
    const key = `test-only-${prefix}`;
    await signIn(page.request);
    await page.goto("/agent/models");
    const sheet = page.getByRole("dialog", { name: "新增模型" });
    const list = async () => {
      const response = await page.request.get(path);
      await expect(response).toBeOK();
      const body = await response.text();
      expect(body).not.toContain(key);
      return JSON.parse(body) as {
        items: { id: string; connectionId: string; name: string; enabled: boolean }[];
        connections: { id: string; name: string; hasApiKey: boolean }[];
      };
    };
    const add = async (name: string, reuse: boolean) => {
      await page.getByRole("button", { name: "新增模型", exact: true }).click();
      await expect(sheet).toHaveAttribute("data-side", "right");
      if (reuse) {
        await sheet.getByText("已有配置", { exact: true }).click();
        const select = sheet.getByRole("combobox", { name: "服务配置" });
        await select.click();
        await page.getByRole("option", { name: new RegExp(prefix) }).click();
        await expect(sheet.getByLabel("API 密钥")).toHaveCount(0);
      } else {
        const create = sheet.getByText("新建配置", { exact: true });
        if (await create.isVisible()) await create.click();
        await sheet.getByRole("combobox", { name: "服务商" }).fill("Vercel");
        await page.getByRole("option", { name: "Vercel AI Gateway" }).click();
        await sheet.getByLabel("服务配置名称").fill(prefix);
        await sheet.getByLabel("API 密钥").fill(key);
      }
      await sheet.getByLabel("模型 ID").fill(name);
      await sheet.getByRole("button", { name: "保存", exact: true }).click();
      await expect(sheet).toBeHidden();
      await expect(page.getByRole("article").filter({ hasText: name })).toBeVisible();
    };
    try {
      await add(`${prefix}-one`, false);
      await add(`${prefix}-two`, true);
      const { items, connections } = await list();
      const connection = connections.find((c) => c.name === prefix);
      expect(connection?.hasApiKey).toBe(true);
      const models = items.filter((m) => m.connectionId === connection?.id);
      expect(models).toHaveLength(2);
      const first = models.find((m) => m.name === `${prefix}-one`)!;
      await page.getByRole("article").filter({ hasText: first.name }).getByRole("switch").click();
      await expect
        .poll(async () => (await list()).items.find((m) => m.id === first.id)?.enabled)
        .toBe(false);
      await expect(await page.request.delete(`${path}/${first.id}`)).toBeOK();
      expect((await list()).connections).toContainEqual(connection);
    } finally {
      const { items, connections } = await list();
      const id = connections.find((c) => c.name === prefix)?.id;
      for (const model of items.filter((m) => m.connectionId === id)) {
        await expect(await page.request.delete(`${path}/${model.id}`)).toBeOK();
      }
      expect((await list()).connections.some((c) => c.name === prefix)).toBe(false);
    }
  });

  test("Model management saves only selected directory models on one connection", async ({
    page,
  }) => {
    const { prefix } = createRunNamespace();
    const path = "/api/agents/models";
    const key = "test-only-" + prefix;
    const items = ["alpha", "beta", "gamma"].map((id) => ({
      name: prefix + "-" + id,
      displayName: id,
    }));
    // CI uses a deterministic provider catalog. Batch persistence and the reread use the real API.
    await page.route("**/api/agents/models/discover", async (route) => {
      await route.fulfill({ json: { source: "public", items } });
    });
    await signIn(page.request);
    const saved = async () => {
      const response = await page.request.get(path);
      await expect(response).toBeOK();
      const body = (await response.json()) as {
        items: { id: string; name: string; connectionId: string }[];
        connections: { id: string; name: string }[];
      };
      const connection = body.connections.find((c) => c.name === prefix);
      return body.items.filter((item) => item.connectionId === connection?.id);
    };
    await page.goto("/agent/models");
    try {
      await page.getByRole("button", { name: "新增模型", exact: true }).click();
      const panel = page.getByRole("dialog", { name: "新增模型" });
      await panel.getByRole("radio", { name: "API", exact: true }).click();
      const create = panel.getByText("新建配置", { exact: true });
      if (await create.isVisible()) await create.click();
      await panel.getByRole("combobox", { name: "服务商" }).fill("Vercel");
      await page.getByRole("option", { name: "Vercel AI Gateway" }).click();
      await panel.getByLabel("服务配置名称").fill(prefix);
      await panel.getByRole("button", { name: "获取模型" }).click();
      await panel.getByRole("checkbox", { name: /alpha/ }).click();
      await panel.getByRole("searchbox", { name: "搜索模型名称或 ID" }).fill("gamma");
      await panel.getByRole("checkbox", { name: /gamma/ }).click();
      expect(await saved()).toHaveLength(0);
      await panel.getByRole("button", { name: "添加 2 个模型" }).click();
      await expect(panel.getByLabel("API 密钥")).toBeFocused();
      await panel.getByLabel("API 密钥").fill(key);
      await panel.getByRole("button", { name: "添加 2 个模型" }).click();
      await expect(panel).toBeHidden();
      await expect(page.getByRole("article").filter({ hasText: prefix })).toHaveCount(2);
      const models = await saved();
      expect(models.map((m) => m.name)).toEqual([prefix + "-alpha", prefix + "-gamma"]);
      expect(new Set(models.map((m) => m.connectionId)).size).toBe(1);
    } finally {
      await page.unroute("**/api/agents/models/discover");
      for (const model of await saved())
        await expect(await page.request.delete(path + "/" + model.id)).toBeOK();
    }
  });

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
      await expect(panel.getByRole("region").getByText(prompt, { exact: true })).toBeVisible();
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
