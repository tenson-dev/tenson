import { expect, type Page, test } from "@playwright/test";

import {
  attachmentTrigger,
  selectAttachmentAction,
  openChat,
  upload,
} from "./helpers/agent-attachments";
import { createRunNamespace, E2E_CONFIG, signIn } from "./helpers/fixtures";

test.skip(process.env.AI_ENABLED !== "true", "PDF analysis requires AI_ENABLED");

async function makePdf(page: Page, scansOnly = false) {
  const scan = '<div style="width:1in;height:1in;background:steelblue"></div>';
  const pages = scansOnly ? [scan] : ["REPORT-PAGE-1", scan, "REPORT-PAGE-3"];
  await page.setContent(
    pages.map((item) => '<section style="break-after:page">' + item + "</section>").join(""),
  );
  return page.pdf({ printBackground: true });
}

test("Copilot inspects existing PDFs and Agent Workspace verifies the cited page after reload", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { suffix } = createRunNamespace();
  const report = "report-" + suffix + ".pdf";
  const scanned = "scanned-" + suffix + ".pdf";
  const ids: number[] = [];
  let thread: string | undefined;
  await signIn(page.request);
  try {
    for (const name of [report, scanned])
      ids.push(
        (
          await upload(
            page.request,
            name,
            await makePdf(page, name === scanned),
            "standalone",
            "application/pdf",
          )
        ).fileId,
      );
    const root = await openChat(page, true);
    await root.getByRole("button", { name: "新对话", exact: true }).click();
    await root.getByRole("textbox", { name: "消息" }).fill("核对 PDF 第三页");
    const trigger = attachmentTrigger(root);
    await selectAttachmentAction(trigger, "从可用文件选择");
    const picker = page.getByRole("dialog", { name: "从可用文件选择" });
    const row = (name: string) => picker.getByRole("listitem").filter({ hasText: name });
    const confirm = picker.getByRole("button", { name: "确认选择" });
    const box = (name: string) => row(name).getByRole("checkbox");
    await expect(row(scanned)).toContainText("检查后可选择");
    await box(scanned).press("Space");
    await expect(row(scanned)).toContainText("正在检查");
    await expect(confirm).toBeDisabled();
    await expect(row(scanned)).toContainText("第 1 页将按图片读取", { timeout: 20_000 });
    await expect(row(scanned)).toContainText("共 1 页，0 页有文字");
    await expect(confirm).toBeEnabled();
    await page.keyboard.press("Escape");
    await selectAttachmentAction(trigger, "从可用文件选择");
    await expect(box(scanned)).toBeEnabled();
    await box(report).press("Space");
    await expect(row(report)).toContainText("共 3 页，2 页有文字", { timeout: 20_000 });
    await expect(row(report)).toContainText("第 2 页将按图片读取");
    await confirm.press("Enter");
    const queue = root.getByRole("list", { name: "附件列表" });
    const card = queue.getByRole("listitem");
    const info = card.getByRole("button", { name: "查看 " + report + " 的读取方式" });
    await card.hover();
    await info.click();
    const details = page.getByRole("dialog", { name: "查看 " + report + " 的读取方式" });
    await expect(details).toContainText("图片内容未经脱敏");
    await expect(details).toContainText("第 2 页将按图片读取");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCSS("width", "64px");
    await expect(card).toHaveCSS("height", "64px");
    const post = page.waitForRequest(
      (req) => req.method() === "POST" && req.url().endsWith("/api/agents/copilot/chat"),
    );
    await root.getByRole("button", { name: "发送", exact: true }).press("Enter");
    const body = (await post).postDataJSON();
    thread = body.threadId;
    expect(body.forwardedProps.attachmentIds).toEqual([ids[0]]);
    await expect(root.getByText("已核对第三页", { exact: true })).toBeVisible({ timeout: 30_000 });
    const source = { name: "附件来源" };
    await expect(root.getByRole("group", source)).toContainText("第 3 页");
    await root.getByRole("button", { name: "关闭", exact: true }).click();
    const main = await openChat(page, false);
    await expect(main.getByRole("group", source)).toContainText(report);
    await page.reload();
    await expect(main.getByRole("group", source)).toContainText("第 3 页");
    await main.getByRole("button", { name: "预览 " + report }).click();
    const reader = page.getByRole("dialog", { name: report });
    await expect(reader.locator("canvas").first()).toBeVisible();
    for (const current of [2, 3]) {
      await reader.getByRole("button", { name: "下一页" }).click();
      await expect(reader.getByText(current + " / 3", { exact: true })).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await main.getByRole("textbox", { name: "消息" }).fill("复核 PDF 第一页");
    await main.getByRole("button", { name: "发送", exact: true }).press("Enter");
    await expect(main.getByText("已复核第一页", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(main.getByRole("group", source)).toHaveText([/第 3 页/, /第 1 页/]);
  } finally {
    if (thread) await page.request.delete("/api/agents/copilot/threads/" + thread);
    for (const id of ids) await page.request.delete("/api/files/" + id);
  }
});

test("Agent Workspace discloses scan delivery and accepts a scan in all three languages", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const buffer = await makePdf(page, true);
  await signIn(page.request);
  const { locale, timezone } = await (await page.request.get("/api/me")).json();
  try {
    for (const [language, uploadLabel, newChat, message, send, warning] of [
      ["zh-CN", "上传本地文件", "新对话", "消息", "发送", "第 1 页将按图片读取"],
      ["en-US", "Upload local files", "New conversation", "Message", "Send", "Read as images: 1."],
      [
        "ja-JP",
        "ローカルファイルをアップロード",
        "新しい会話",
        "メッセージ",
        "送信",
        "1 ページは画像として読み取ります",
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
      const main = await openChat(page, false);
      await main.getByRole("button", { name: newChat, exact: true }).click();
      const prompt = main.getByRole("textbox", { name: message, exact: true });
      await prompt.fill("Check the title");
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        selectAttachmentAction(attachmentTrigger(main), uploadLabel),
      ]);
      await chooser.setFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer });
      const status = main.getByRole("status").filter({ hasText: "scan.pdf" });
      await expect(status).toContainText(warning, { timeout: 20_000 });
      await expect(prompt).toHaveValue("Check the title");
      await expect(main.getByRole("button", { name: send, exact: true })).toBeEnabled();
    }
  } finally {
    await expect(
      await page.request.patch("/api/me/preferences", { data: { locale, timezone } }),
    ).toBeOK();
  }
});
