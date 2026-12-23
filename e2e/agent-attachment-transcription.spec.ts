import { execFile } from "node:child_process";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { attachmentTrigger, selectAttachmentAction } from "./helpers/agent-attachments";
import { E2E_CONFIG, signIn } from "./helpers/fixtures";

test.skip(
  process.env.AI_ENABLED !== "true" || process.env.E2E_ISOLATED_DATABASE !== "true",
  "Audio checks require the isolated ASR fixture",
);

async function choose(page: Page, trigger: Locator, path: string, label = "上传本地文件") {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    selectAttachmentAction(trigger, label),
  ]);
  await chooser.setFiles(path);
}

test("Copilot streams ten segments across reload, Agent Workspace verifies a time range and can stop a second run", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await using dir = await mkdtempDisposable(join(tmpdir(), "browser-recording-"));
  const recording = join(dir.path, "review.wav");
  await promisify(execFile)("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=sample_rate=8000:duration=600",
    recording,
  ]);
  await signIn(page.request);
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/notices/inbox"),
    page.goto("/"),
  ]);
  let submissions = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/api/agents/copilot/chat" && !url.search)
      submissions++;
  });
  await page.getByRole("button", { name: "打开 AI 副驾驶" }).click();
  const drawer = page.getByRole("dialog", { name: "AI 副驾驶" });
  await drawer.getByRole("button", { name: "新对话", exact: true }).click();
  const upload = async (root: Locator) => {
    const trigger = attachmentTrigger(root);
    await expect(trigger).toHaveAccessibleDescription(/音视频每个.*MP4 仅适合轻量录屏/);
    await choose(page, trigger, recording);
    await expect(root.getByRole("status").filter({ hasText: "review.wav" })).toContainText(
      "可发送",
      { timeout: 20_000 },
    );
    const details = { name: "查看 review.wav 的读取方式" };
    await root.getByRole("button", details).click();
    await expect(page.getByRole("dialog", details)).toContainText("MP4 只分析音轨");
    await page.keyboard.press("Escape");
    const input = root.getByRole("textbox", { name: "消息" });
    await input.fill("核对录音");
    await input.press("Enter");
    await expect(root.getByText(/正在转写 [1-9]\/10/)).toBeVisible({ timeout: 20_000 });
    await expect(root.getByRole("status").filter({ hasText: "正在转写" })).toHaveCount(1);
  };
  await upload(drawer);
  await drawer.getByRole("button", { name: "关闭", exact: true }).click();
  await page.goto("/agent/chat");
  const main = page.getByRole("main");
  await expect(main.getByText(/正在转写 [1-9]\/10/)).toBeVisible();
  const [replay] = await Promise.all([
    page.waitForRequest(
      (request) => {
        const url = new URL(request.url());
        return (
          request.method() === "GET" &&
          url.pathname === "/api/agents/copilot/chat" &&
          url.searchParams.has("runId")
        );
      },
      { timeout: 15_000 },
    ),
    page.reload(),
  ]);
  expect(
    new URL(replay.url()).searchParams.has("offset") ||
      (await replay.headerValue("last-event-id")) !== null,
  ).toBe(true);
  await expect(main.getByText("已核对十段录音", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText("已转写 10/10", { exact: true })).toHaveCount(1);
  expect(submissions).toBe(1);
  const input = main.getByRole("textbox", { name: "消息" });
  await expect(input).toBeEditable();
  await input.fill("复核第 66 秒");
  await input.press("Enter");
  await expect(main.getByText("已核实指定的发言", { exact: true })).toBeVisible();
  const source = main.getByRole("group", { name: "附件来源" });
  await expect(source).toContainText("review.wav");
  await expect(source).toContainText("01:00–02:00");
  await expect(main).not.toContainText("E2E-AUDIO-VERIFIED");
  await main.getByRole("button", { name: "新对话", exact: true }).click();
  await upload(main);
  await main.getByRole("button", { name: "停止生成" }).press("Enter");
  await expect(main.getByText("已停止转写")).toBeVisible();
  await page.reload();
  await expect(main.getByText("已停止转写")).toBeVisible();
  await expect(main.getByText("已核对十段录音")).toHaveCount(0);
});

test("MP4 selection explains track-only processing and rejects silent recordings in each language", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await using dir = await mkdtempDisposable(join(tmpdir(), "browser-no-track-"));
  const silent = join(dir.path, "silent.mp4");
  await promisify(execFile)("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=size=24x24:rate=1:duration=1",
    "-c:v",
    "mpeg4",
    silent,
  ]);
  await signIn(page.request);
  const { locale, timezone } = await (await page.request.get("/api/me")).json();
  try {
    for (const [language, newChat, label, hint, warning, send] of [
      ["zh-CN", "新对话", "上传本地文件", "MP4 仅适合轻量录屏", "没有可读取的音轨。", "发送"],
      [
        "en-US",
        "New conversation",
        "Upload local files",
        "Only the audio track is analyzed.",
        "No readable audio track was found.",
        "Send",
      ],
      [
        "ja-JP",
        "新しい会話",
        "ローカルファイルをアップロード",
        "音声のみを分析します。",
        "読み取れる音声トラックがありません。",
        "送信",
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
      const trigger = attachmentTrigger(main);
      await choose(page, trigger, silent, label);
      await expect(trigger).toHaveAccessibleDescription(new RegExp(hint));
      await expect(main.getByRole("status").filter({ hasText: "silent.mp4" })).toContainText(
        warning,
        { timeout: 15_000 },
      );
      await expect(main.getByRole("button", { name: send, exact: true })).toBeDisabled();
    }
  } finally {
    await expect(
      await page.request.patch("/api/me/preferences", { data: { locale, timezone } }),
    ).toBeOK();
  }
});
