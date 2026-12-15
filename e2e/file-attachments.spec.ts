import { readFile } from "node:fs/promises";

import { expect, type Locator, type Page, test } from "@playwright/test";

import { createRunNamespace, signIn, waitForTableReady } from "./helpers/fixtures";

async function openExample(page: Page) {
  const connected = page.waitForResponse(
    (response) => response.url().endsWith("/api/events/stream") && response.ok(),
  );
  await page.goto("/examples/attachments");
  await connected;
}

type Attachment = { name: string; mimeType: string; buffer: Buffer };

async function choose(page: Page, field: Locator, files: Attachment[]) {
  const chooser = page.waitForEvent("filechooser");
  await field.getByRole("button", { name: "选择文件" }).click();
  await (await chooser).setFiles(files);
}

async function expectDownload(field: Locator, file: Attachment) {
  const [download] = await Promise.all([
    field.page().waitForEvent("download"),
    field.getByRole("button", { name: `下载 ${file.name}`, exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(file.name);
  expect(await readFile(await download.path())).toEqual(file.buffer);
}

test("文件管理在窄屏下刷新后保留来源和日期，清除日期不改变来源", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page.request);
  await page.goto("/system/files");
  await waitForTableReady(page);
  const main = page.getByRole("main");
  for (const name of ["文件来源", "文件类型", "关联状态"]) {
    await expect(main.getByRole("button", { name, exact: true })).toHaveCSS(
      "border-top-style",
      "dashed",
    );
  }
  await main.getByRole("button", { name: "文件来源", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "独立上传" }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("bizType") === "standalone");
  await main.getByRole("button", { name: "选择日期" }).click();
  const calendar = page.getByRole("dialog", { name: "选择日期" });
  await expect(calendar).toBeInViewport({ ratio: 1 });
  const lastWeek = calendar.getByRole("button", { name: "近 7 天" });
  await expect(lastWeek).toBeInViewport({ ratio: 1 });
  await lastWeek.click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("bizType") === "standalone" &&
      url.searchParams.has("startAt") &&
      url.searchParams.has("endBefore"),
  );
  const filtered = page.url();
  await page.reload();
  await waitForTableReady(page);
  await expect(page).toHaveURL(filtered);
  await expect(main.getByRole("button", { name: /文件来源.*独立上传/ })).toBeVisible();
  for (const name of ["开始日期", "结束日期"]) {
    await expect(main.getByRole("textbox", { name, exact: true })).toHaveValue(/\d{4}/);
  }
  await main.getByRole("button", { name: "清除日期" }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("bizType") === "standalone" &&
      !url.searchParams.has("startAt") &&
      !url.searchParams.has("endBefore"),
  );
});

test("附件按字段保存并可从文件管理追溯，只有成功保存才会替换原文件", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page.request);
  const { suffix } = createRunNamespace();
  const recordNo = `HT-${suffix}`;
  const path = `/api/attachment-examples/${recordNo}`;
  const body = { name: "正文.txt", mimeType: "text/plain", buffer: Buffer.from("正文初稿") };
  const sheet = { name: "报价.csv", mimeType: "text/csv", buffer: Buffer.from("id,cost\n1,35") };
  const note = { name: "备注.txt", mimeType: "text/plain", buffer: Buffer.from("补充说明 A") };
  const dialog = page.getByRole("dialog");
  const bodyField = dialog.getByRole("group", { name: /正文/ });
  const savedBody = page.getByRole("list", { name: "正文" });
  const heading = page.getByRole("heading", { name: recordNo, exact: true });
  const readRecord = async () => {
    const response = await page.request.get(path);
    await expect(response).toBeOK();
    return (await response.json()) as { body: { id: number }[]; supplements: { id: number }[] };
  };
  const uploadBody = async (file: Attachment) => {
    await choose(page, bodyField, [file]);
    const confirmation = page.waitForResponse(
      (response) => /\/api\/files\/\d+\/confirm$/.test(response.url()) && response.ok(),
    );
    await bodyField.getByRole("button", { name: /开始上传/ }).click();
    const { id } = (await (await confirmation).json()) as { id: number };
    await expect(bodyField.getByText("已上传", { exact: true })).toBeVisible();
    return id;
  };

  const records = new Set<string>();
  try {
    await test.step("在两个字段选择文件，保存并重新加载原记录", async () => {
      await openExample(page);
      await page.getByRole("button", { name: "新建记录" }).click();
      await dialog.getByRole("textbox").fill(recordNo);
      await choose(page, bodyField, [body]);
      await choose(page, dialog.getByRole("group", { name: /补充材料/ }), [sheet, note]);
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(heading).toBeVisible();
      records.add(path);
      await page.reload();
      await expect(heading).toBeVisible();
      const supplements = page.getByRole("list", { name: "补充材料" }).getByRole("listitem");
      await expect(supplements).toHaveCount(2);
      await expect(supplements).toContainText([sheet.name, note.name]);
      await expect(supplements.first()).toContainText(`CSV · ${sheet.buffer.length} B`);
      await expect(savedBody).toContainText(body.name);
      await expect(savedBody).toContainText(`TXT · ${body.buffer.length} B`);
      await expectDownload(supplements.first(), sheet);
      await expectDownload(savedBody, body);
    });

    await test.step("按单号、来源与类型筛选，关闭详情后从原行重新进入业务记录", async () => {
      await page.getByRole("link", { name: "文件管理", exact: true }).click();
      const main = page.getByRole("main");
      await main.getByRole("textbox", { name: "搜索文件名或业务单号" }).fill(recordNo);
      const rows = main.getByRole("row").filter({ hasText: recordNo });
      await expect(page).toHaveURL((url) => url.searchParams.get("keyword") === recordNo);
      await expect(rows).toHaveCount(3);
      for (const file of [body, sheet, note]) {
        await expect(rows.filter({ hasText: file.name })).toHaveCount(1);
      }
      await main.getByRole("button", { name: "文件来源", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "业务附件" }).click();
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("bizType") === "general_attachment",
      );
      await main.getByRole("button", { name: "文件类型" }).click();
      await page.getByText("CSV", { exact: true }).click();
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText(sheet.name);
      const detail = rows.getByRole("button", { name: "详情" });
      const filtered = page.url();
      await detail.press("Enter");
      await expect(dialog.getByRole("heading", { name: sheet.name })).toBeVisible();
      await expect(dialog.getByText("业务附件", { exact: true })).toBeVisible();
      await expect(dialog.getByText("补充材料", { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(detail).toBeFocused();
      await expect(page).toHaveURL(filtered);
      await detail.click();
      await dialog.getByRole("link", { name: new RegExp(recordNo) }).click();
      await expect(heading).toBeVisible();
    });

    const original = await readRecord();
    const edit = page.getByRole("button", { name: "编辑", exact: true });
    await test.step("撤销移除后用新文件替换正文，取消编辑只留下暂存", async () => {
      await edit.click();
      await bodyField.getByRole("button", { name: `移除 ${body.name}` }).click();
      await expect(bodyField).toContainText("0 / 1");
      await expect(bodyField.getByText("待移除", { exact: true })).toBeVisible();
      const undo = bodyField.getByRole("button", { name: `撤销移除 ${body.name}` });
      await undo.click();
      await expect(bodyField).toContainText("1 / 1");
      await expect(bodyField.getByText("已保存", { exact: true })).toBeVisible();
      const cancelled = await uploadBody({
        name: `取消-${suffix}.txt`,
        mimeType: "text/plain",
        buffer: Buffer.from("放弃的候选"),
      });
      await expect(undo).toBeDisabled();
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "放弃改动", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      await page.reload();
      await expect(heading).toBeVisible();
      expect(await readRecord()).toEqual(original);
      const detail = await page.request.get(`/api/files/${cancelled}`);
      await expect(detail).toBeOK();
      expect(await detail.json()).toMatchObject({ associationStatus: "unlinked", references: [] });
    });

    await test.step("另一个表单先保存了候选文件，重新上传后只替换正文", async () => {
      await edit.click();
      const draft = { name: "修订.txt", mimeType: "text/plain", buffer: Buffer.from("修订稿") };
      const id = await uploadBody(draft);
      // 模拟两个窗口先后提交同一暂存，第二次保存应被业务接口拒绝。
      const other = `OTHER-${suffix}`;
      const first = await page.request.post("/api/attachment-examples", {
        data: { recordNo: other, body: [id], supplements: [] },
      });
      await expect(first).toBeOK();
      records.add(`/api/attachment-examples/${other}`);
      const save = dialog.getByRole("button", { name: "保存修改" });
      const failed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === path && response.request().method() === "PATCH",
      );
      await save.click();
      expect((await failed).status()).toBe(400);
      await expect(page.getByText(/附件已不可用.*请重新选择/).first()).toBeVisible();
      await expect(save).toBeEnabled();
      expect(await readRecord()).toEqual(original);
      await expectDownload(bodyField, body);
      await bodyField.getByRole("button", { name: `移除 ${draft.name}` }).click();
      const revised = { ...draft, buffer: Buffer.from("修订后的正文") };
      await choose(page, bodyField, [revised]);
      await save.click();
      await expect(dialog).toBeHidden();
      await page.reload();
      await expectDownload(savedBody, revised);
      expect((await readRecord()).supplements).toEqual(original.supplements);
      const oldLink = await page.request.get(`/api/files/${original.body[0]!.id}/download-url`);
      expect(oldLink.status()).toBe(404);
    });

    await test.step("删除后无法再从原记录或文件管理签发新链接", async () => {
      const saved = await readRecord();
      await page.getByRole("button", { name: "删除", exact: true }).click();
      await page.getByRole("button", { name: "确认删除" }).click();
      await expect(heading).toHaveCount(0);
      expect((await page.request.get(path)).status()).toBe(404);
      records.delete(path);
      expect(
        (await page.request.get(`${path}/body/${saved.body[0]!.id}/download-url`)).status(),
      ).toBe(404);
      for (const file of [...saved.body, ...saved.supplements]) {
        expect((await page.request.get(`/api/files/${file.id}/download-url`)).status()).toBe(404);
      }
    });
  } finally {
    for (const record of records) await expect(await page.request.delete(record)).toBeOK();
  }
});

test("从表单调整补充材料顺序，取消时恢复，保存后按新顺序回显", async ({ page }) => {
  await signIn(page.request);
  const recordNo = `ORDER-${createRunNamespace().suffix}`;
  const dialog = page.getByRole("dialog");
  const field = dialog.getByRole("group", { name: /补充材料/ });
  const draft = field.getByRole("listitem");
  const saved = page.getByRole("list", { name: "补充材料" }).getByRole("listitem");
  const edit = page.getByRole("button", { name: "编辑", exact: true });
  const textFile = (name: string) => ({
    name: `${name}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from(name),
  });
  const a = textFile("A");
  const b = textFile("B");
  const c = textFile("C");

  await openExample(page);
  await page.getByRole("button", { name: "新建记录" }).click();
  await dialog.getByRole("textbox").fill(recordNo);
  await choose(page, field, [a, b]);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: recordNo, exact: true })).toBeVisible();
  try {
    await edit.click();
    await field.getByRole("button", { name: "上移 B.txt" }).press("Enter");
    await expect(draft).toContainText([b.name, a.name]);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "放弃改动", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await edit.click();
    await expect(draft).toContainText([a.name, b.name]);
    await field.getByRole("button", { name: "下移 A.txt" }).press("Space");
    await dialog.getByRole("button", { name: "保存修改" }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(saved).toContainText([b.name, a.name]);

    await edit.click();
    await choose(page, field, [c]);
    await field.getByRole("button", { name: "上移 C.txt" }).click();
    await expect(draft).toContainText([b.name, c.name, a.name]);
    await dialog.getByRole("button", { name: "保存修改" }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(saved).toHaveCount(3);
    await expect(saved).toContainText([b.name, c.name, a.name]);
    await expectDownload(saved.nth(1), c);
  } finally {
    await expect(await page.request.delete(`/api/attachment-examples/${recordNo}`)).toBeOK();
  }
});

test("同一字段的旧编辑窗口不能覆盖另一窗口刚追加的文件", async ({ page, context }) => {
  await signIn(page.request);
  const recordNo = "CONCURRENT-" + createRunNamespace().suffix;
  const path = "/api/attachment-examples/" + recordNo;
  await expect(
    await page.request.post("/api/attachment-examples", { data: { recordNo, supplements: [] } }),
  ).toBeOK();
  const other = await context.newPage();
  try {
    for (const [editor, name] of [
      [page, "甲.txt"],
      [other, "乙.txt"],
    ] as const) {
      await editor.goto("/examples/attachments?recordNo=" + recordNo);
      await editor.getByRole("button", { name: "编辑", exact: true }).click();
      const field = editor.getByRole("dialog").getByRole("group", { name: /补充材料/ });
      await choose(editor, field, [{ name, mimeType: "text/plain", buffer: Buffer.from(name) }]);
      await expect(field.getByText(name, { exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await other.getByRole("button", { name: "保存修改" }).click();
    await expect(other.getByText(/此栏附件已被修改/)).toBeVisible();
    await expect(other.getByRole("dialog")).toBeVisible();
    await other.getByRole("button", { name: "取消", exact: true }).click();
    await other.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(other.getByRole("dialog")).toContainText("甲.txt");
    const current = await page.request.get(path);
    expect(await current.json()).toMatchObject({ supplements: [{ originalName: "甲.txt" }] });
  } finally {
    await other.close();
    await expect(await page.request.delete(path)).toBeOK();
  }
});
