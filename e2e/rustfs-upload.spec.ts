import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { expect, type Response, test } from "@playwright/test";

import { signIn } from "./helpers/fixtures";

test("私有桶支持浏览器直传，重复初始化后保留内容并允许继续上传", async ({ page }) => {
  // 仅在测试目标就是当前 Compose 项目时重配桶，避免远端 E2E 改动开发者本机环境。
  test.skip(process.env.E2E_RUSTFS_REINIT !== "1", "需要隔离的本地 RustFS 和 Compose 初始化器");
  test.setTimeout(90_000);
  await signIn(page.request);
  const connected = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/events/stream" && response.ok(),
  );
  await page.goto("/components");
  await connected;
  const card = page.locator('[data-slot="card"]').filter({
    has: page.getByRole("heading", { name: "文件上传", exact: true }),
  });
  const confirmations: Response[] = [];
  page.on("response", (response) => {
    if (/^\/api\/files\/\d+\/confirm$/.test(new URL(response.url()).pathname)) {
      confirmations.push(response);
    }
  });

  const files = [
    { name: "报价单.txt", mimeType: "text/plain", buffer: Buffer.from("初稿") },
    { name: "条目.csv", mimeType: "text/csv", buffer: Buffer.from("id,cost\n1,35") },
    { name: "修订.txt", mimeType: "text/plain", buffer: Buffer.from("修订后的文件") },
  ];
  const upload = async (batch: typeof files, total: number) => {
    const chooser = page.waitForEvent("filechooser");
    await card.getByRole("button", { name: "选择文件" }).click();
    await (await chooser).setFiles(batch);
    await card.getByRole("button", { name: /开始上传/ }).click();
    await expect(card.getByText("已上传", { exact: true })).toHaveCount(total);
    expect(confirmations).toHaveLength(total);
  };

  await upload(files.slice(0, 2), 2);
  await promisify(execFile)("docker", ["compose", "run", "--rm", "--no-deps", "rustfs-init"]);
  await upload(files.slice(2), 3);

  const expected = new Map(files.map((file) => [file.name, file.buffer]));
  for (const response of confirmations) {
    expect(response.status()).toBe(200);
    const file = (await response.json()) as { id: number; originalName: string; sizeBytes: number };
    const local = expected.get(file.originalName);
    expect(expected.delete(file.originalName)).toBe(true);
    expect(file.sizeBytes).toBe(local?.byteLength);
    const link = await page.request.get(`/api/files/${file.id}/download-url`);
    await expect(link).toBeOK();
    const { downloadUrl } = (await link.json()) as { downloadUrl: string };
    const object = await fetch(downloadUrl);
    expect(object.ok).toBe(true);
    expect(Buffer.from(await object.arrayBuffer())).toEqual(local);
    const unsigned = new URL(downloadUrl);
    unsigned.search = "";
    expect((await fetch(unsigned)).status).toBe(403);
  }
});
