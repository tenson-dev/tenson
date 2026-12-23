import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import { type createRunNamespace, type E2EAdminFixtures, signIn } from "./fixtures";

const threads = "/api/agents/copilot/threads";

export function attachmentTrigger(root: Locator | Page) {
  return root.getByRole("button", { name: /^(添加附件|Add attachment|添付ファイルを追加)$/ });
}

export async function selectAttachmentAction(trigger: Locator, name: string) {
  await expect(trigger).toBeEnabled();
  await trigger.press("Enter");
  const item = trigger.page().getByRole("menuitem", { name, exact: true });
  await expect(item).toBeVisible();
  await item.press("Enter");
}

export async function expectSentAttachments(list: Locator, names: string[]) {
  const items = list.getByRole("listitem");
  await expect(items).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    await expect(
      items.nth(index).getByRole("button", { name: "下载 " + name, exact: true }),
    ).toHaveCount(1);
  }
  const layout = await list.evaluate((el) => {
    const bounds = Array.from(el.children, (child) => child.getBoundingClientRect());
    return {
      rows: new Set(bounds.map((item) => item.top)).size,
      square: bounds.every(({ width, height }) => width === 64 && height === 64),
    };
  });
  expect(layout).toEqual({ rows: 1, square: true });
  await expect(list).toHaveText("", { useInnerText: true });
}

export async function upload(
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

export async function openChat(page: Page, drawer: boolean) {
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

export async function signInColleague(
  request: APIRequestContext,
  page: Page,
  ns: ReturnType<typeof createRunNamespace>,
  fixtures: E2EAdminFixtures,
) {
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
}
