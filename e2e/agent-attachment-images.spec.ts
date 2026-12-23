import { test, expect, type Locator } from "@playwright/test";

import {
  attachmentTrigger,
  expectSentAttachments,
  selectAttachmentAction,
  openChat,
  upload,
  signInColleague,
} from "./helpers/agent-attachments";
import { createRunNamespace, E2EAdminFixtures, E2E_CONFIG, signIn } from "./helpers/fixtures";

test.skip(process.env.AI_ENABLED !== "true", "Image attachments require AI_ENABLED");

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAMCAIAAADUCbv3AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFElEQVQYlWP4z8CABzGMSjNQPVgAVuV3iX/EAgUAAAAASUVORK5CYII=";
const gif =
  "R0lGODlhIAAgAIAAAExpcf8AACH/C05FVFNDQVBFMi4wAwEAAAAh+QQFCgAAACwAAAAAIAAgAAACHoyPqcvtD6OctNqLs968+w+G4kiW5omm6sq27gubBQAh+QQFCgAAACwAAAAAIAAgAIBMaXEAAP8CHoyPqcvtD6OctNqLs968+w+G4kiW5omm6sq27gubBQA7";

async function addImage(box: Locator, action: "paste" | "drop") {
  const data = await box.page().evaluateHandle(
    ({ content, action }) => {
      const transfer = new DataTransfer();
      const file = action === "paste" ? ["capture.png", "image/png"] : ["motion.gif", "image/gif"];
      transfer.items.add(
        new File([Uint8Array.from(atob(content), (c) => c.charCodeAt(0))], file[0]!, {
          type: file[1],
        }),
      );
      return transfer;
    },
    { action, content: action === "paste" ? png : gif },
  );
  if (action === "paste")
    expect(
      await box.evaluate(
        (element, clipboardData) =>
          element.dispatchEvent(
            new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
          ),
        data,
      ),
    ).toBe(false);
  else await box.dispatchEvent("drop", { dataTransfer: data });
  await data.dispose();
}

for (const drawer of [true, false]) {
  test(`${drawer ? "Copilot" : "Agent Workspace"} sends a colleague's originals, a pasted screenshot and a dropped animation`, async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(12_000);
    const ns = createRunNamespace();
    const fixtures = await E2EAdminFixtures.create(ns);
    const recordNo = "HT-" + ns.suffix;
    const records = "/api/attachment-examples";
    let originalId: number | undefined;
    let thread: string | undefined;
    let saved = false;
    await signIn(request);
    try {
      await signInColleague(request, page, ns, fixtures);
      const original = await upload(
        request,
        ns.prefix + "-quote.txt",
        "COLLEAGUE-QUOTE",
        "standalone",
      );
      originalId = original.fileId;
      const business = await upload(
        request,
        ns.prefix + "-business.png",
        Buffer.from(png, "base64"),
        "general_attachment",
        "image/png",
      );
      await expect(
        await request.post(records, {
          data: { recordNo, body: [], supplements: [business.fileId] },
        }),
      ).toBeOK();
      saved = true;
      const posts: string[] = [];
      let puts = 0;
      let originals = 0;
      page.on("request", (req) => {
        if (req.method() === "PUT") puts++;
        if (req.method() !== "POST") return;
        if (req.url().endsWith("/api/agents/copilot/chat")) {
          thread = req.postDataJSON().threadId;
          posts.push(req.postData()!);
        }
        if (req.url().endsWith("/attachments/previews") && req.postDataJSON().original) originals++;
      });
      const root = await openChat(page, drawer);
      await root.getByRole("button", { name: "新对话", exact: true }).click();
      const box = root.getByRole("textbox", { name: "消息" });
      const send = root.getByRole("button", { name: "发送", exact: true });
      const question = "核对图片与报价";
      await box.fill(question);
      if (drawer) await page.setViewportSize({ width: 360, height: 660 });
      const trigger = attachmentTrigger(root);
      await expect(trigger).toBeEnabled();
      await selectAttachmentAction(trigger, "从可用文件选择");
      const picker = page.getByRole("dialog", { name: "从可用文件选择" });
      const row = (name: string) => picker.getByRole("listitem").filter({ hasText: name });
      const confirm = picker.getByRole("button", { name: "确认选择" });
      await expect(confirm).toBeInViewport();
      await expect(picker.getByText("支持的文件格式")).toHaveCount(0);
      await row(original.fileName).getByRole("checkbox").press("Space");
      const photo = row(business.fileName);
      await expect(photo.locator("img")).toHaveJSProperty("naturalWidth", 10);
      await expect(photo.locator("img")).toHaveAttribute("src", /^blob:/);
      await expect(picker.getByRole("table")).toHaveCount(0);
      expect(
        await picker.evaluate((el) => el.getBoundingClientRect().height / window.innerHeight),
      ).toBeLessThanOrEqual(0.81);
      await expect(photo).toContainText("检查后可选择");
      await photo.getByRole("checkbox").press("Space");
      await expect(confirm).toBeDisabled();
      await expect(confirm).toBeEnabled({ timeout: 15000 });
      await confirm.press("Enter");
      await expect(trigger).toBeFocused();
      const queue = root.getByRole("list", { name: "附件列表" });
      await addImage(box, "paste");
      await expect(box).toHaveValue(question);
      await addImage(box, "drop");
      await expect(send).toBeDisabled();
      const names = [original.fileName, business.fileName, "capture.png", "motion.gif"];
      await expect(queue.getByRole("listitem")).toContainText(names);
      await expect(queue).toContainText("仅分析首帧", { timeout: 18000 });
      await expect(send).toBeEnabled();
      await expect(queue.locator("img")).toHaveCount(3);
      await expect(queue.locator("img").first()).toHaveJSProperty("naturalWidth", 10);
      await expect(queue.getByText("仅首帧", { exact: true })).toBeVisible();
      await queue.getByRole("button", { name: "预览 " + business.fileName }).click();
      await expect(page.getByRole("dialog", { name: business.fileName })).toBeVisible();
      await page.keyboard.press("Escape");
      await send.press("Enter");
      await expect(root.getByText("报价与三张处理图顺序一致", { exact: true })).toBeVisible({
        timeout: 30000,
      });
      await expect(root.getByRole("list", { name: "已发送的附件" }).locator("img")).toHaveCount(3);
      expect(puts).toBe(2);
      expect(JSON.parse(posts[0]!).forwardedProps.attachmentIds.slice(0, 2)).toEqual([
        original.fileId,
        business.fileId,
      ]);
      await page.setViewportSize({ width: 1280, height: 850 });
      if (drawer) await root.getByRole("button", { name: "关闭", exact: true }).click();
      // Cross a calendar day without putting the browser beyond the real
      // Session lifetime. The second view also sees expired five-minute URLs.
      await page.clock.setFixedTime(Date.now() - 24 * 60 * 60 * 1000);
      const other = await openChat(page, !drawer);
      const sent = other.getByRole("list", { name: "已发送的附件" });
      await expectSentAttachments(sent, names);
      const thumbs = sent.locator("img");
      await expect(thumbs).toHaveCount(3);
      await expect(thumbs.last()).toHaveJSProperty("naturalWidth", 32);
      expect(originals).toBe(0);
      const view = sent.getByRole("button", { name: "预览 capture.png" });
      await view.press("Enter");
      await expect(
        page.getByRole("dialog", { name: "capture.png" }).locator(".viewer-canvas img"),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(view).toBeFocused();
      expect(originals).toBe(1);
      await page.clock.setFixedTime(Date.now() + 6 * 60 * 1000);
      const renewed = page.waitForRequest(
        (req) => req.url().endsWith("/attachments/previews") && !req.postDataJSON().original,
      );
      // The drawer restores its open state from this Session on reload.
      await page.reload();
      expect((await renewed).postDataJSON().attachmentIds).toEqual(
        JSON.parse(posts[0]!).forwardedProps.attachmentIds.slice(1),
      );
      await expect(thumbs).toHaveCount(3);
      await other.getByRole("textbox", { name: "消息" }).fill("继续核对图片");
      await other.getByRole("button", { name: "发送", exact: true }).press("Enter");
      await expect(other.getByText("已复核上一轮图片", { exact: true })).toBeVisible({
        timeout: 30000,
      });
      expect(posts).toHaveLength(2);
      expect(posts.join("")).not.toMatch(/UklGR|COLLEAGUE-QUOTE|capture.png|Signature=|previewUrl/);
    } catch (error) {
      await page.screenshot({ path: test.info().outputPath("image-attachments.png") });
      throw error;
    } finally {
      if (thread) await page.request.delete("/api/agents/copilot/threads/" + thread);
      if (saved) await request.delete(records + "/" + recordNo);
      if (originalId) await request.delete("/api/files/" + originalId);
      await fixtures.cleanup();
      await fixtures.dispose();
    }
  });
}

test("animation status announces the processing mode in all three languages", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page.request);
  const { locale, timezone } = await (await page.request.get("/api/me")).json();
  try {
    for (const [language, label, firstFrame] of [
      ["zh-CN", "上传本地文件", "仅分析首帧"],
      ["en-US", "Upload local files", "only the first frame"],
      ["ja-JP", "ローカルファイルをアップロード", "最初のフレームのみを分析"],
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
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        selectAttachmentAction(trigger, label),
      ]);
      await chooser.setFiles({
        name: "motion.gif",
        mimeType: "image/gif",
        buffer: Buffer.from(gif, "base64"),
      });
      await expect(page.getByRole("status").filter({ hasText: "motion.gif" })).toContainText(
        firstFrame,
        { timeout: 15000 },
      );
    }
  } finally {
    await expect(
      await page.request.patch("/api/me/preferences", { data: { locale, timezone } }),
    ).toBeOK();
  }
});
