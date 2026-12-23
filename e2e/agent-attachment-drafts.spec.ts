import { expect, type Locator, type Page, test } from "@playwright/test";

import { attachmentTrigger, selectAttachmentAction } from "./helpers/agent-attachments";
import { E2E_CONFIG, loginViaUI, signIn } from "./helpers/fixtures";

test.skip(process.env.AI_ENABLED !== "true", "Agent uploads require AI_ENABLED");

async function choose(page: Page, trigger: Locator, name: string, label = "上传本地文件") {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    selectAttachmentAction(trigger, label),
  ]);
  await chooser.setFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from("Local draft preview"),
  });
}

for (const surface of ["Copilot", "Agent Workspace"]) {
  test(`${surface} supports keyboard uploads, retry, drop, preview and abandoning TXT drafts`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const drawer = surface === "Copilot";
    if (drawer) {
      await loginViaUI(page, {
        username: E2E_CONFIG.adminUsername,
        password: E2E_CONFIG.adminPassword,
      });
    } else {
      await signIn(page.request);
    }
    const threads = "/api/agents/copilot/threads";
    const previous = await (await page.request.get(threads)).json();
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") requests.push(new URL(request.url()).pathname);
    });
    if (drawer) {
      await page.getByRole("button", { name: "打开 AI 副驾驶" }).click();
    } else {
      await page.goto("/agent/chat");
    }
    const root = drawer ? page.getByRole("dialog", { name: "AI 副驾驶" }) : page.getByRole("main");
    const newChat = root.getByRole("button", { name: "新对话", exact: true });
    await newChat.click();
    const trigger = attachmentTrigger(root);
    const box = root.getByRole("textbox", { name: "消息" });
    const send = root.getByRole("button", { name: "发送", exact: true });
    const list = root.getByRole("list", { name: "附件列表" });
    await expect(trigger).toBeEnabled();
    await box.fill("核对这份材料");
    // Simulate a failure between PUT and confirmation. The retry must not create another object.
    await page.route(
      "**/attachments/*/confirm",
      (route) => route.fulfill({ status: 503, json: { message: "请重试确认" } }),
      { times: 1 },
    );
    await choose(page, trigger, "first.txt");
    await expect(list.getByRole("status")).toContainText("请重试确认");
    await expect(send).toBeDisabled();
    await list.getByRole("button", { name: "重试确认 first.txt" }).press("Enter");
    await expect(list.getByRole("status")).toContainText("可发送");
    expect(requests.filter((path) => path.endsWith("/presign-upload"))).toHaveLength(1);
    const preview = list.getByRole("button", { name: "预览 first.txt" });
    await preview.press("Enter");
    await expect(page.getByRole("dialog", { name: "first.txt" })).toContainText(
      "Local draft preview",
    );
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
    const dataTransfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      for (let i = 0; i < 4; i++) {
        data.items.add(new File(["Quote".repeat(i + 1)], "second.txt", { type: "text/plain" }));
      }
      return data;
    });
    await box.dispatchEvent("drop", { dataTransfer });
    await dataTransfer.dispose();
    await expect(list.getByRole("status").filter({ hasText: "可发送" })).toHaveCount(5);
    await page.setViewportSize({ width: 360, height: 660 });
    await expect(root.getByText("今天想处理什么？", { exact: true })).toBeInViewport({
      ratio: 0.99,
    });
    await expect(send).toBeInViewport({ ratio: 0.99 });
    const layout = await list.evaluate((element) => ({
      rows: new Set(Array.from(element.children, (item) => item.getBoundingClientRect().top)).size,
      scrollable: element.scrollWidth > element.clientWidth,
    }));
    expect(layout).toEqual({ rows: 1, scrollable: true });
    const last = list.getByRole("button", { name: "预览 第 5 项，second.txt" });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await list.getByRole("button", { name: "移除 first.txt" }).press("Enter");
    await expect(trigger).toBeFocused();
    await expect(list.getByRole("status").filter({ hasText: "second.txt" })).toHaveCount(4);
    await expect(list.getByRole("button", { name: "预览 第 4 项，second.txt" })).toBeVisible();
    await expect(box).toHaveValue("核对这份材料");
    await expect(root.getByRole("button", { name: "清空附件" })).toHaveCount(0);
    for (let remaining = 4; remaining > 0; remaining--) {
      const remove = list.getByRole("button", { name: /^移除 / });
      await expect(remove).toHaveCount(remaining);
      await remove.last().click();
    }
    await expect(list).toHaveCount(0);
    // Keep a response in flight across a conversation switch.
    const held = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    await page.route(
      "**/attachments/*/confirm",
      async (route) => {
        const response = await route.fetch();
        started.resolve();
        await held.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await choose(page, trigger, "late.txt");
    await started.promise;
    await expect(send).toBeDisabled();
    await newChat.click();
    held.resolve();
    await expect(trigger).toBeEnabled();
    await expect(list).toHaveCount(0);
    expect(requests.filter((path) => path.endsWith("/chat"))).toEqual([]);
    expect(await (await page.request.get(threads)).json()).toEqual(previous);
  });
}

test("Agent Workspace announces upload readiness in en-US and ja-JP", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page.request);
  const { locale, timezone } = await (await page.request.get("/api/me")).json();
  try {
    for (const [language, label, state] of [
      ["en-US", "Upload local files", "Ready to send"],
      ["ja-JP", "ローカルファイルをアップロード", "送信可能"],
    ] as const) {
      await expect(
        await page.request.patch("/api/me/preferences", {
          data: { locale: language, timezone: "UTC" },
        }),
      ).toBeOK();
      await page
        .context()
        .addCookies([{ name: "admin-locale", value: language, url: E2E_CONFIG.baseURL }]);
      await page.goto("/agent/chat");
      const trigger = attachmentTrigger(page);
      await expect(trigger).toBeEnabled();
      await choose(page, trigger, "draft.txt", label);
      await expect(page.getByRole("status").filter({ hasText: "draft.txt" })).toContainText(state);
    }
  } finally {
    await expect(
      await page.request.patch("/api/me/preferences", { data: { locale, timezone } }),
    ).toBeOK();
  }
});
