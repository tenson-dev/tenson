import { expect, type Locator, type Page, test } from "@playwright/test";

import { E2E_CONFIG, signIn } from "./helpers/fixtures";

test.skip(process.env.AI_ENABLED !== "true", "Document analysis requires AI_ENABLED");

async function upload(
  page: Page,
  trigger: Locator,
  content: string,
  name = "quotes.csv",
  mimeType = "text/csv",
) {
  // Hydrating a newly selected thread briefly disables its composer.
  // A keyboard event sent during that window cannot open the file chooser.
  await expect(trigger).toBeEnabled();
  await trigger.focus();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: 10_000 }),
    trigger.press("Enter"),
  ]);
  await chooser.setFiles({
    name,
    mimeType,
    buffer: Buffer.from(content),
  });
}

test("Copilot and Agent Workspace show verified source coordinates across a reload and a follow-up", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page.request);
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/notices/inbox"),
    page.goto("/"),
  ]);
  await page.getByRole("button", { name: "打开 AI 副驾驶" }).click();
  const drawer = page.getByRole("dialog", { name: "AI 副驾驶" });
  await drawer.getByRole("button", { name: "新对话", exact: true }).click();
  const trigger = drawer.getByRole("button", { name: "上传本地文件" });
  // Chromium on some platforms reports a TypeScript file as an MPEG stream.
  await upload(page, trigger, "type Quote = { sku: string }", "quote.ts", "video/mp2t");
  await expect(drawer.getByRole("status").filter({ hasText: "quote.ts" })).toContainText(
    "按文本处理",
  );
  const contents = [
    "编号,单价,备注",
    ...Array.from(
      { length: 150 },
      (_, i) => `SKU-${i + 2},${i === 111 ? "报价待核" : "常规"},${"材料".repeat(50)}`,
    ),
  ].join("\n");
  await upload(page, trigger, contents);
  await expect(drawer.getByRole("status").filter({ hasText: "quotes.csv" })).toContainText(
    "按表格处理",
  );
  await drawer.getByRole("textbox", { name: "消息" }).fill("检查样本外的报价");
  await drawer.getByRole("button", { name: "发送", exact: true }).click();
  const source = { name: "附件来源" };
  await expect(drawer.getByText("已查到待核报价", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("group", source)).toContainText("quotes.csv");
  await expect(drawer.getByRole("group", source)).toContainText("附件 2");
  await expect(drawer.getByRole("group", source)).toContainText("第 113 行");
  await drawer.getByRole("button", { name: "关闭", exact: true }).click();
  await page.goto("/agent/chat");
  const workspace = page.getByRole("main");
  await expect(workspace.getByRole("group", source)).toContainText("第 113 行");
  await page.reload();
  await expect(workspace.getByRole("group", source)).toContainText("quotes.csv");
  await expect(workspace.getByRole("group", source)).toContainText("第 113 行");
  await workspace.getByRole("textbox", { name: "消息" }).fill("再看下一行报价");
  await workspace.getByRole("button", { name: "发送", exact: true }).click();
  await expect(workspace.getByText("下一行报价正常", { exact: true })).toBeVisible();
  await expect(workspace.getByRole("group", source)).toHaveText([/第 113 行/, /第 114 行/]);
});

test("overlong CSV cells retain the prompt and show a localized limit in all three languages", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page.request);
  const { locale, timezone } = await (await page.request.get("/api/me")).json();
  try {
    for (const [language, uploadLabel, newChat, message, send, warning] of [
      ["zh-CN", "上传本地文件", "新对话", "消息", "发送", "单元格内容不能超过 2,000 个字符"],
      [
        "en-US",
        "Upload local files",
        "New conversation",
        "Message",
        "Send",
        "Each cell can contain up to 2,000 characters",
      ],
      [
        "ja-JP",
        "ローカルファイルをアップロード",
        "新しい会話",
        "メッセージ",
        "送信",
        "セルの上限は 2,000 文字です",
      ],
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
      const main = page.getByRole("main");
      await main.getByRole("button", { name: newChat, exact: true }).click();
      await upload(
        page,
        main.getByRole("button", { name: uploadLabel }),
        "Label\n" + "X".repeat(2001),
      );
      const prompt = main.getByRole("textbox", { name: message, exact: true });
      await prompt.fill("Review the quote");
      const button = main.getByRole("button", { name: send, exact: true });
      await button.click();
      await expect(main.getByRole("status").filter({ hasText: "quotes.csv" })).toContainText(
        warning,
      );
      await expect(prompt).toHaveValue("Review the quote");
      await expect(button).toBeDisabled();
    }
  } finally {
    await expect(
      await page.request.patch("/api/me/preferences", { data: { locale, timezone } }),
    ).toBeOK();
  }
});
