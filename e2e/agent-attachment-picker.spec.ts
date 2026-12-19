import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { createRunNamespace, E2EAdminFixtures, E2E_CONFIG, signIn } from "./helpers/fixtures";

test.skip(process.env.AI_ENABLED !== "true", "File selection requires AI_ENABLED");

const chat = "/api/agents/copilot/chat";
const threads = "/api/agents/copilot/threads";

async function upload(
  client: APIRequestContext,
  fileName: string,
  content: string | Buffer,
  source: "standalone" | "general_attachment" | { threadId: string },
  mimeType = "text/plain",
) {
  const base =
    typeof source === "string" ? "/api/files" : `${threads}/${source.threadId}/attachments`;
  const data = typeof content === "string" ? Buffer.from(content) : content;
  const response = await client.post(`${base}/presign-upload`, {
    data: {
      fileName,
      mimeType,
      sizeBytes: data.length,
      ...(typeof source === "string" ? { bizType: source } : {}),
    },
  });
  await expect(response).toBeOK();
  const { fileId, uploadUrl, headers } = (await response.json()) as {
    fileId: number;
    uploadUrl: string;
    headers: Record<string, string>;
  };
  await expect(await client.put(uploadUrl, { headers, data })).toBeOK();
  await expect(await client.post(`${base}/${fileId}/confirm`)).toBeOK();
  return { fileId, fileName };
}

async function openChat(page: Page, drawer: boolean) {
  if (drawer) {
    const connected = page.waitForResponse(
      (res) => res.url().endsWith("/api/events/stream") && res.ok(),
    );
    await page.goto("/");
    await connected;
    await page.getByRole("button", { name: "打开 AI 副驾驶" }).click();
    return page.getByRole("dialog", { name: "AI 副驾驶" });
  }
  await page.goto("/agent/chat");
  return page.getByRole("main");
}

for (const surface of ["Copilot", "Agent Workspace"]) {
  test(`${surface} keeps the other four files and question after one source disappears`, async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(10_000);
    const ns = createRunNamespace();
    const fixtures = await E2EAdminFixtures.create(ns);
    const recordNo = `HT-${ns.suffix}`;
    const records = "/api/attachment-examples";
    const fileIds = new Set<number>();
    const threadIds = new Set<string>();
    let saved = false;
    await signIn(request);
    try {
      const created = await request.post("/api/roles", {
        data: {
          name: ns.roleName,
          code: ns.roleCode,
          dataScope: "ALL",
          permissionCodes: [
            "agent:chat",
            "example:attachment:read",
            "system:file:list",
            "system:file:download",
            "system:file:upload",
          ],
        },
      });
      await expect(created).toBeOK();
      const role = (await created.json()) as { id: number };
      fixtures.trackRole(role);
      await fixtures.provisionUser({
        username: ns.userAUsername,
        password: ns.userPassword,
        email: ns.userAEmail,
        name: ns.userAName,
        roleIds: [role.id],
      });
      await signIn(page.request, ns.userAUsername, ns.userPassword);
      const original = await upload(
        request,
        `${ns.prefix}-original.txt`,
        "STANDALONE-DOC",
        "standalone",
      );
      fileIds.add(original.fileId);
      const removed = await upload(
        request,
        `${ns.prefix}-retired.txt`,
        "RETIRED-DOC",
        "standalone",
      );
      fileIds.add(removed.fileId);
      const business = await upload(
        request,
        `${ns.prefix}-business.txt`,
        "BUSINESS-DOC",
        "general_attachment",
      );
      await expect(
        await request.post(records, {
          data: { recordNo, body: [business.fileId], supplements: [] },
        }),
      ).toBeOK();
      saved = true;
      const threadId = crypto.randomUUID();
      threadIds.add(threadId);
      const old = await upload(
        page.request,
        `${ns.prefix}-history.txt`,
        "BATCH-ASH BATCH-ELM PRIOR-DOC",
        { threadId },
      );
      const seed = await page.request.post(chat, {
        data: {
          threadId,
          runId: crypto.randomUUID(),
          context: [],
          tools: [],
          state: {},
          forwardedProps: { attachmentIds: [old.fileId] },
          messages: [
            { id: crypto.randomUUID(), role: "user", content: "核对附件批次（历史材料）" },
          ],
        },
      });
      expect(await seed.text()).toContain("RUN_FINISHED");

      const puts: string[] = [];
      const checks: string[] = [];
      const posts: { forwardedProps: { attachmentIds: number[] } }[] = [];
      page.on("request", (req) => {
        if (req.method() === "PUT") puts.push(req.url());
        if (req.method() !== "POST") return;
        const path = new URL(req.url()).pathname;
        if (path.endsWith("/candidates/check")) checks.push(path);
        if (path === chat) {
          const post = req.postDataJSON();
          threadIds.add(post.threadId);
          posts.push(post);
        }
      });
      const drawer = surface === "Copilot";
      const root = await openChat(page, drawer);
      await root.getByRole("button", { name: "新对话", exact: true }).click();
      const prompt = "核对混合原件";
      const box = root.getByRole("textbox", { name: "消息" });
      await box.fill(prompt);
      const queue = root.getByRole("list", { name: "附件列表" });
      const trigger = root.getByRole("button", { name: "从可用文件选择" });
      const picker = page.getByRole("dialog", { name: "从可用文件选择" });
      const checkbox = (name: string) =>
        picker.getByRole("row").filter({ hasText: name }).getByRole("checkbox");
      await expect(trigger).toBeEnabled();
      await trigger.press("Enter");
      await checkbox(original.fileName).press("Space");
      await expect(picker.getByText("还可选择 4 个文件")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      await expect(queue).toHaveCount(0);
      expect(checks).toEqual([]);
      await expect(trigger).toBeEnabled();
      await trigger.press("Enter");
      await expect(checkbox(original.fileName)).toHaveAttribute("aria-checked", "false");
      await picker.getByRole("textbox", { name: "搜索文件名" }).fill(ns.prefix);
      await expect(picker.getByRole("checkbox")).toHaveCount(4);
      await checkbox(original.fileName).press("Space");
      await picker.getByRole("button", { name: "文件来源", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "业务附件" }).click();
      await expect(picker.getByRole("checkbox")).toHaveCount(1);
      const preview = picker
        .getByRole("row")
        .filter({ hasText: business.fileName })
        .getByRole("button", { name: /预览/ });
      await preview.press("Enter");
      await expect(page.getByRole("dialog", { name: business.fileName })).toContainText(
        "BUSINESS-DOC",
      );
      await page.keyboard.press("Escape");
      await expect(preview).toBeFocused();
      await checkbox(business.fileName).press("Space");
      await picker.getByRole("button", { name: /文件来源.*业务附件/ }).click();
      await page.getByRole("menuitem", { name: "清除筛选" }).click();
      await expect(picker.getByRole("checkbox")).toHaveCount(4);
      for (const file of [original, business])
        await expect(checkbox(file.fileName)).toHaveAttribute("aria-checked", "true");
      for (const file of [old, removed]) await checkbox(file.fileName).press("Space");
      await picker.getByRole("button", { name: "确认选择" }).press("Enter");
      await expect(trigger).toBeFocused();
      await expect(queue.getByRole("status").filter({ hasText: "可发送" })).toHaveCount(4);
      expect(checks).toHaveLength(1);
      await trigger.press("Enter");
      await expect(checkbox(original.fileName)).toBeDisabled();
      await expect(checkbox(original.fileName)).toHaveAttribute("aria-checked", "true");
      await expect(picker.getByText("还可选择 1 个文件")).toBeVisible();
      await picker.getByRole("button", { name: "取消", exact: true }).press("Enter");
      await expect(trigger).toBeFocused();
      expect(checks).toHaveLength(1);
      expect(puts).toEqual([]);
      const local = "local.txt";
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        root.getByRole("button", { name: "上传本地文件" }).press("Enter"),
      ]);
      const confirmed = page.waitForResponse((res) =>
        /\/attachments\/\d+\/confirm$/.test(res.url()),
      );
      await chooser.setFiles({
        name: local,
        mimeType: "text/plain",
        buffer: Buffer.from("LOCAL-DOC"),
      });
      const { fileId: localId } = (await (await confirmed).json()) as { fileId: number };
      await expect(queue.getByRole("status").filter({ hasText: "可发送" })).toHaveCount(5);
      expect(puts).toHaveLength(1);
      await page.setViewportSize({ width: 360, height: 660 });
      const move = queue.getByRole("button", { name: "上移 local.txt" });
      await move.scrollIntoViewIfNeeded();
      await expect(move).toBeInViewport({ ratio: 0.99 });
      await move.press("Enter");
      await expect(move).toBeFocused();
      await move.press("Enter");
      const ordered = [original.fileId, business.fileId, localId, old.fileId];
      await expect(queue.getByRole("listitem")).toContainText([
        original.fileName,
        business.fileName,
        local,
        old.fileName,
        removed.fileName,
      ]);
      await expect(await request.delete(`/api/files/${removed.fileId}`)).toBeOK();
      fileIds.delete(removed.fileId);
      const send = root.getByRole("button", { name: "发送", exact: true });
      const rejection = page.waitForResponse(
        (res) => res.request().method() === "POST" && res.url().endsWith(chat),
      );
      await send.press("Enter");
      const denied = await rejection;
      expect(denied.status()).toBe(403);
      expect((await denied.json()).invalidAttachments).toEqual([
        { fileId: removed.fileId, code: "UNAVAILABLE" },
      ]);
      await expect(queue.getByRole("listitem").filter({ hasText: removed.fileName })).toContainText(
        "附件暂不可用",
      );
      await expect(queue.getByRole("status").filter({ hasText: "可发送" })).toHaveCount(4);
      await expect(box).toHaveValue(prompt);
      await expect(send).toBeDisabled();
      const remove = queue.getByRole("button", { name: `移除 ${removed.fileName}` });
      await remove.scrollIntoViewIfNeeded();
      await expect(remove).toBeInViewport({ ratio: 0.99 });
      await remove.press("Enter");
      await expect(root.getByRole("button", { name: "上传本地文件" })).toBeFocused();
      await send.press("Enter");
      await expect(root.getByText("四份原件顺序正确", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      expect(posts.map((post) => post.forwardedProps.attachmentIds)).toEqual([
        [...ordered, removed.fileId],
        ordered,
      ]);
      expect(puts).toHaveLength(1);
      await page.setViewportSize({ width: 1280, height: 720 });
      if (drawer) await root.getByRole("button", { name: "关闭", exact: true }).click();
      const other = await openChat(page, !drawer);
      const sent = other.getByRole("list", { name: "已发送的附件" });
      await expect(sent.getByRole("listitem")).toContainText([
        original.fileName,
        business.fileName,
        local,
        old.fileName,
      ]);
      const view = sent.getByRole("button", { name: `预览 ${old.fileName}` });
      await view.press("Enter");
      await expect(page.getByRole("dialog", { name: old.fileName })).toContainText("PRIOR-DOC");
      await page.keyboard.press("Escape");
      await expect(view).toBeFocused();
    } catch (error) {
      await page.screenshot({ path: test.info().outputPath("before-cleanup.png") });
      throw error;
    } finally {
      for (const id of threadIds) await page.request.delete(`${threads}/${id}`);
      if (saved) await request.delete(`${records}/${recordNo}`);
      for (const id of fileIds) await request.delete(`/api/files/${id}`);
      await fixtures.cleanup();
      await fixtures.dispose();
    }
  });
}

test("available files explain a disabled selection in each supported language", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page.request);
  const { locale, timezone } = await (await page.request.get("/api/me")).json();
  // A single sample.txt in an ordinary archive. ZIP is available to file management only.
  const archive = Buffer.from(
    "UEsDBBQAAAAAAKubk13DdgvxBgAAAAYAAAAKAAAAc2FtcGxlLnR4dHNhbXBsZVBLAQIUAxQAAAAAAKubk13DdgvxBgAAAAYAAAAKAAAAAAAAAAAAAACAAQAAAABzYW1wbGUudHh0UEsFBgAAAAABAAEAOAAAAC4AAAAAAA==",
    "base64",
  );
  const file = await upload(
    page.request,
    `${createRunNamespace().prefix}-archive.zip`,
    archive,
    "standalone",
    "application/zip",
  );
  try {
    for (const [language, label, reason] of [
      ["zh-CN", "从可用文件选择", "当前对话不支持此文件格式"],
      ["en-US", "Choose from available files", "This file format is unavailable in this chat"],
      ["ja-JP", "利用可能なファイルから選択", "このチャットではこのファイル形式は使えません"],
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
      const trigger = page.getByRole("button", { name: label });
      await expect(trigger).toBeEnabled();
      await trigger.press("Enter");
      const row = page
        .getByRole("dialog", { name: label })
        .getByRole("row")
        .filter({ hasText: file.fileName });
      await expect(row.getByRole("checkbox")).toBeDisabled();
      await expect(row.getByText(reason)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
  } finally {
    await page.request.delete(`/api/files/${file.fileId}`);
    await expect(
      await page.request.patch("/api/me/preferences", { data: { locale, timezone } }),
    ).toBeOK();
  }
});
