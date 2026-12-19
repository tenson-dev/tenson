import { expect, test as base } from "@playwright/test";

import { createRunNamespace, E2EAdminFixtures, E2E_CONFIG, signIn } from "./helpers/fixtures";

const models = "/api/agents/models";
const assignments = models + "/scenes";
const test = base.extend<{ modelUser: { roleId: number; prefix: string } }>({
  modelUser: async ({ page, request }, use) => {
    const ns = createRunNamespace();
    const fixtures = await E2EAdminFixtures.create(ns);
    try {
      await signIn(request);
      const role = await request.post("/api/roles", {
        data: { code: ns.roleCode, name: ns.roleName, permissionCodes: ["agent:model:list"] },
      });
      await expect(role).toBeOK();
      const created = (await role.json()) as { id: number; code: string };
      fixtures.trackRole(created);
      await fixtures.provisionUser({
        username: ns.userAUsername,
        name: ns.userAName,
        email: ns.userAEmail,
        password: ns.userPassword,
        roleIds: [created.id],
      });
      await signIn(page.request, ns.userAUsername, ns.userPassword);
      await use({ roleId: created.id, prefix: ns.prefix });
    } finally {
      try {
        await fixtures.cleanup();
      } finally {
        await fixtures.dispose();
      }
    }
  },
});

test.skip(process.env.AI_ENABLED !== "true", "Model Management requires AI_ENABLED");
test.describe.configure({ timeout: 90_000 });

test("a User with list Permission cannot edit Model Assignments", async ({
  page,
  modelUser: _modelUser,
}) => {
  await page.goto("/agent/models");
  await expect(page.getByRole("heading", { name: "模型管理", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "场景配置" })).toHaveCount(0);
  expect(
    (
      await page.request.put(assignments, { data: { attachmentTranscriptionModelId: null } })
    ).status(),
  ).toBe(403);
});

test("saves attachment transcription, keeps a rejected choice and shows the next assignment in three Locales", async ({
  page,
  request,
  modelUser,
}) => {
  // The required assignments have no reset operation. Never replace them on a shared database.
  test.skip(process.env.E2E_ISOLATED_DATABASE !== "true", "Requires a disposable database");
  await expect(
    await request.patch("/api/roles/" + modelUser.roleId, {
      data: { permissionCodes: ["agent:model:list", "agent:model:update"] },
    }),
  ).toBeOK();
  const { prefix } = modelUser;
  const created = await request.post(models, {
    data: {
      type: "chat",
      name: prefix + "-chat",
      displayName: "",
      enabled: true,
      connection: {
        name: prefix,
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        accountId: "",
        gatewayId: "",
        apiKey: "test-only-" + prefix,
      },
    },
  });
  await expect(created).toBeOK();
  const { id, connectionId } = (await created.json()) as { id: string; connectionId: string };
  async function add(type: string, name: string, enabled = true) {
    const result = await request.post(models, {
      data: { type, connectionId, name, enabled, displayName: "" },
    });
    await expect(result).toBeOK();
    return ((await result.json()) as { id: string }).id;
  }
  const embeddingModelId = await add("embedding", prefix + "-embedding");
  const stale = await add("asr", prefix + "-first");
  const second = await add("asr", prefix + "-second");
  await add("asr", prefix + "-disabled", false);
  const choice = { modelId: id, api: "responses", reasoningEffort: null };
  const scenes = {
    chat: choice,
    memory: { ...choice, embeddingModelId },
    evaluation: { ...choice, samplePercent: 10 },
    attachmentTranscriptionModelId: null,
  };
  await expect(await request.put(assignments, { data: scenes })).toBeOK();
  const read = async () => {
    const result = await page.request.get(models);
    await expect(result).toBeOK();
    return (await result.json()).scenes;
  };
  async function open(title: string, label: string) {
    await page.getByRole("button", { name: title, exact: true }).click();
    return page.getByRole("dialog", { name: title }).getByRole("combobox", { name: label });
  }
  async function save(status: number) {
    const [result] = await Promise.all([
      page.waitForResponse(
        (res) => new URL(res.url()).pathname === assignments && res.request().method() === "PUT",
      ),
      page.getByRole("dialog").getByRole("button", { name: "保存", exact: true }).click(),
    ]);
    expect(result.status()).toBe(status);
  }
  await page.goto("/agent/models");
  const speech = await open("场景配置", "语音识别模型");
  await expect(speech).toHaveText("不启用");
  await speech.click();
  await expect(page.getByRole("option", { name: new RegExp(prefix) })).toHaveCount(2);
  await page.getByRole("option", { name: new RegExp(prefix + "-first") }).click();
  await expect(
    await request.put(models + "/" + stale, {
      data: { connectionId, name: prefix + "-first", type: "asr", displayName: "", enabled: false },
    }),
  ).toBeOK();
  await save(400);
  await expect(speech).toContainText(prefix + "-first");
  expect(await read()).toEqual(scenes);
  await speech.click();
  await page.getByRole("option", { name: new RegExp(prefix + "-second") }).click();
  await save(200);
  await expect(page.getByRole("dialog")).toBeHidden();
  expect(await read()).toEqual({ ...scenes, attachmentTranscriptionModelId: second });
  for (const [locale, title, label] of [
    ["en-US", "Model assignments", "Speech recognition model"],
    ["ja-JP", "用途別設定", "音声認識モデル"],
  ] as const) {
    await expect(await page.request.patch("/api/me/preferences", { data: { locale } })).toBeOK();
    // Admin renders the first frame from the same Locale cookie its language menu writes.
    await page
      .context()
      .addCookies([{ name: "admin-locale", value: locale, url: E2E_CONFIG.baseURL }]);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(await open(title, label)).toContainText(prefix + "-second");
  }
  await page.getByRole("combobox", { name: "音声認識モデル" }).click();
  await page.getByRole("option", { name: "使用しない", exact: true }).click();
  await save(200);
  await expect(page.getByRole("dialog")).toBeHidden();
  expect(await read()).toEqual(scenes);
});
