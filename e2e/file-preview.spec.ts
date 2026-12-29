import { expect, test } from "@playwright/test";

import { createRunNamespace, signIn, waitForTableReady } from "./helpers/fixtures";

test("文件预览使用私有原件，切换格式和查看附件不触发下载", async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(9_000);
  const { prefix } = createRunNamespace();
  const recordNo = `HT-${prefix}`;
  const ids: number[] = [];
  const { request } = page;
  await signIn(request);
  await page.setContent('<h1 style="break-after:page">Project report</h1><p>Delivery schedule</p>');
  const pdf = await page.pdf();
  await page.setContent(
    '<div style="width:600px;height:320px;background:linear-gradient(120deg,#2854a3,#56c599);font:42px sans-serif;color:white;padding:40px">Project report</div>',
  );
  const png = await page.locator("div").screenshot();
  const downloadRequests: string[] = [];
  const previews: string[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/download-url")) downloadRequests.push(path);
    if (path.endsWith("/preview-url")) previews.push(path);
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  async function upload(ext: string, mimeType: string, data: Buffer) {
    const fileName = `${prefix}.${ext}`;
    const signed = await request.post("/api/files/presign-upload", {
      data: { fileName, mimeType, sizeBytes: data.length, bizType: "standalone" },
    });
    await expect(signed).toBeOK();
    const { fileId, headers, uploadUrl } = (await signed.json()) as {
      fileId: number;
      headers: Record<string, string>;
      uploadUrl: string;
    };
    await expect(await request.put(uploadUrl, { data, headers })).toBeOK();
    await expect(await request.post(`/api/files/${fileId}/confirm`)).toBeOK();
    ids.push(fileId);
    return { id: fileId, name: fileName };
  }
  let saved = false;
  try {
    const image = await upload("png", "image/png", png);
    const report = await upload("pdf", "application/pdf", pdf);
    const table = await upload(
      "csv",
      "text/csv",
      Buffer.from('code,price,note\r\n001,"5,800","red, blue\r\ngreen"'),
    );
    const note = await upload("txt", "text/plain", Buffer.from("Project description"));
    await page.goto("/system/files");
    await waitForTableReady(page);
    const preview = ({ name, id }: typeof image) =>
      page.getByRole("button", { name: `预览 ${name} (#${id})`, exact: true });
    const dialog = (name: string) => page.getByRole("dialog", { name, exact: true });
    await expect(preview(image)).toBeVisible();
    expect(previews).toEqual([]);
    await page
      .getByRole("row")
      .filter({ hasText: image.name })
      .getByRole("button", { name: `详情 ${image.name} (#${image.id})`, exact: true })
      .click();
    const thumbnail = dialog("文件详情").getByRole("button", { name: `预览 ${image.name}` });
    await expect(thumbnail.locator("img")).toBeVisible();
    await thumbnail.click();
    const photo = dialog(image.name);
    const visibleImage = photo.getByRole("img", { name: image.name });
    await expect(visibleImage).toBeVisible();
    const original = await visibleImage.boundingBox();
    await photo.getByRole("button", { name: "放大" }).click();
    await expect
      .poll(async () => (await visibleImage.boundingBox())?.width)
      .toBeGreaterThan(original!.width);
    await page.keyboard.press("Escape");
    await expect(photo).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(previews).toEqual([`/api/files/${image.id}/preview-url`]);

    await preview(report).click();
    const reader = dialog(report.name);
    const firstPage = reader.locator("canvas").first();
    await expect(firstPage).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await firstPage.boundingBox())?.width).toBeLessThan(390);
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect.poll(async () => (await firstPage.boundingBox())?.width).toBeGreaterThan(390);
    await reader.getByRole("button", { name: "下一页" }).click();
    await expect(reader.getByText("2 / 2", { exact: true })).toBeVisible();
    await reader.getByRole("searchbox").fill("Delivery");
    await reader.getByRole("searchbox").press("ArrowLeft");
    await expect(reader.getByText("1 / 1", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await preview(table).click();
    await expect(dialog(table.name).getByText("5,800")).toBeVisible();
    const csv = dialog(table.name);
    await expect(csv.getByText("red, blue green")).toBeVisible();
    const heading = await csv.getByRole("columnheader", { name: "2" }).boundingBox();
    const price = await csv.getByRole("cell", { name: "5,800" }).boundingBox();
    expect(heading!.x).toBeCloseTo(price!.x, 0);
    await page.keyboard.press("Escape");

    const connected = page.waitForResponse(
      (response) => response.url().endsWith("/api/events/stream") && response.ok(),
    );
    await page.goto("/examples/attachments");
    await connected;
    await page.getByRole("button", { name: "新建记录" }).click();
    const form = page.getByRole("dialog", { name: "新建记录" });
    await form.getByRole("textbox", { name: /业务单号/ }).fill(recordNo);
    await form
      .getByRole("group", { name: /补充材料/ })
      .getByRole("button", { name: "从文件管理选择" })
      .click();
    const picker = page.getByRole("dialog", { name: "从文件管理选择" });
    const candidate = picker.getByRole("listitem").filter({ hasText: note.name });
    await candidate.getByRole("button", { name: "预览" }).click();
    await expect(dialog(note.name).getByText("Project description")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(candidate.getByRole("checkbox")).not.toBeChecked();
    await candidate.getByRole("checkbox").click();
    await picker
      .getByRole("listitem")
      .filter({ hasText: table.name })
      .getByRole("checkbox")
      .click();
    await picker.getByRole("button", { name: "确认选择" }).click();
    await form.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: recordNo })).toBeVisible();
    saved = true;
    await page.getByRole("button", { name: `预览 ${note.name}`, exact: true }).click();
    await expect(dialog(note.name).getByText("Project description")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(dialog(table.name).getByText("001")).toBeVisible();
    expect(previews.slice(-2)).toEqual(
      [note, table].map(
        ({ id }) => `/api/attachment-examples/${recordNo}/supplements/${id}/preview-url`,
      ),
    );
    expect(downloadRequests).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    if (saved) await expect(await request.delete(`/api/attachment-examples/${recordNo}`)).toBeOK();
    for (const id of ids) await expect(await request.delete(`/api/files/${id}`)).toBeOK();
  }
});
