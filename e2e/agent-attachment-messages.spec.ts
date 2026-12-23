import { readFile } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";

import { attachmentTrigger, expectSentAttachments } from "./helpers/agent-attachments";
import { signIn } from "./helpers/fixtures";

test.skip(process.env.AI_ENABLED !== "true", "Chat attachments require AI_ENABLED");

async function openConversation(page: Page, drawer: boolean) {
  if (!drawer) {
    await page.goto("/agent/chat");
    return page.getByRole("main");
  }
  // The SSR header appears before the dashboard starts its client-side queries.
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/notices/inbox"),
    page.goto("/"),
  ]);
  await page.getByRole("button", { name: "打开 AI 副驾驶" }).click();
  return page.getByRole("dialog", { name: "AI 副驾驶" });
}

for (const surface of ["Copilot", "Agent Workspace"]) {
  test(`${surface} submits five ordered TXT files in one row and reopens the originals in the other conversation view`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signIn(page.request);
    const drawer = surface === "Copilot";
    const root = await openConversation(page, drawer);
    await root.getByRole("button", { name: "新对话", exact: true }).click();
    const posts: { messages: unknown[]; forwardedProps: unknown }[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/agents/copilot/chat"
      )
        posts.push(request.postDataJSON());
    });
    const trigger = attachmentTrigger(root);
    await trigger.click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "上传本地文件" }).click(),
    ]);
    const secondFile = "华东供应商季度报价单_机电设备_修订版_含税价_elm.txt";
    const names = ["ash.txt", secondFile, "oak.txt", "pine.txt", "cedar.txt"];
    await chooser.setFiles(
      names.map((name) => ({
        name,
        mimeType: "text/plain",
        buffer: Buffer.from(
          "BATCH-" + (name === secondFile ? "ELM" : name.split(".")[0]!.toUpperCase()),
        ),
      })),
    );
    const prompt = "核对附件批次";
    await root.getByRole("textbox", { name: "消息" }).fill(prompt);
    const queue = root.getByRole("list", { name: "附件列表" });
    await expect(queue.getByRole("status").filter({ hasText: "可发送" })).toHaveCount(5);
    if (!drawer) {
      // Lose the HTTP reply only after the server has accepted the POST.
      // Hydrating the thread must reveal the answer without a second turn.
      await page.route(
        "**/api/agents/copilot/chat",
        async (route) => {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          await route.abort("failed");
        },
        { times: 1 },
      );
    }
    await root.getByRole("button", { name: "发送", exact: true }).click();
    await expect(root.getByText("已核对两个批次", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(queue).toHaveCount(0);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.messages).toEqual([
      {
        role: "user",
        content: prompt,
        id: expect.stringMatching(
          /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
        ),
      },
    ]);
    expect(posts[0]!.forwardedProps).toEqual({
      attachmentIds: names.map(() => expect.any(Number)),
    });
    expect(JSON.stringify(posts[0])).not.toMatch(/\.txt|BATCH-|Signature=/);
    await expect(root.getByRole("list", { name: "已发送的附件" })).toHaveCount(1);
    if (drawer) {
      // Copilot remembers its open state across navigation in this tab.
      await root.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(root).toBeHidden();
    }
    const other = await openConversation(page, !drawer);
    const sent = other.getByRole("list", { name: "已发送的附件" });
    await expectSentAttachments(sent, names);
    if (drawer) {
      await page.reload();
      await expectSentAttachments(sent, names);
    }
    await page.setViewportSize({ width: 360, height: 660 });
    await expectSentAttachments(sent, names);
    await expect.poll(() => sent.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const last = sent.getByRole("button", { name: "预览 cedar.txt" });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 0.99 });
    const downloadButton = sent.getByRole("button", { name: `下载 ${secondFile}` });
    await downloadButton.scrollIntoViewIfNeeded();
    await expect(downloadButton).toBeInViewport({ ratio: 0.99 });
    const preview = sent.getByRole("button", { name: "预览 ash.txt" });
    await preview.focus();
    await expect(preview).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "ash.txt" })).toContainText("BATCH-ASH");
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
    const [download] = await Promise.all([page.waitForEvent("download"), downloadButton.click()]);
    expect(download.suggestedFilename()).toBe(secondFile);
    expect(await readFile(await download.path(), "utf8")).toBe("BATCH-ELM");
    await other.getByRole("textbox", { name: "消息" }).fill("再确认上一条记录");
    await other.getByRole("button", { name: "发送", exact: true }).click();
    await expect(other.getByText("已再次核对", { exact: true })).toBeVisible();
    expect(posts).toHaveLength(2);
    expect(posts[1]!.messages).toEqual([
      { role: "user", id: expect.any(String), content: "再确认上一条记录" },
    ]);
    expect(JSON.stringify(posts[1])).not.toMatch(/attachmentIds|\.txt|BATCH-|Signature=/);
  });
}
