import { readFile } from "node:fs/promises";

import {
  type APIRequestContext,
  type APIResponse,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

import { createRunNamespace, signIn, waitForTableReady } from "./helpers/fixtures";

type FileInput = { name: string; mimeType: string; buffer: Buffer };
type FileItem = { id: number; originalName: string };

async function json<T>(pending: Promise<APIResponse>): Promise<T> {
  const response = await pending;
  await expect(response).toBeOK();
  return response.json() as Promise<T>;
}

async function provisionUsers(admin: APIRequestContext, userIds: string[], roleIds: number[]) {
  const ns = createRunNamespace();
  const { items } = await json<{ items: { id: number; parentId: number | null }[] }>(
    admin.get("/api/departments"),
  );
  const parentId = items.find((item) => item.parentId === null)!.id;
  const createDepartment = async (name: string) => {
    const dept = await json<{ id: number }>(
      admin.post("/api/departments", { data: { parentId, name } }),
    );
    return dept.id;
  };
  const deptA = await createDepartment(ns.deptAName);
  const deptB = await createDepartment(ns.deptBName);
  const common = [
    "system:file:list",
    "system:file:upload",
    "system:file:download",
    "example:attachment:read",
  ];
  const users = [
    {
      username: ns.userAUsername,
      name: ns.userAName,
      email: ns.userAEmail,
      deptId: deptA,
      role: { dataScope: "SELF", permissionCodes: [...common, "system:file:delete"] },
    },
    {
      username: ns.userBUsername,
      name: ns.userBName,
      email: ns.userBEmail,
      deptId: deptB,
      role: {
        dataScope: "CUSTOM",
        customDeptIds: [deptA, deptB],
        permissionCodes: [
          ...common,
          "example:attachment:create",
          "example:attachment:update",
          "example:attachment:delete",
        ],
      },
    },
  ];
  for (const { role, ...user } of users) {
    const created = await json<{ id: number }>(
      admin.post("/api/roles", { data: { code: user.username, name: user.name, ...role } }),
    );
    roleIds.push(created.id);
    const { id } = await json<{ id: string }>(
      admin.post("/api/users", {
        data: { ...user, password: ns.userPassword, roleIds: [created.id] },
      }),
    );
    userIds.push(id);
  }
  return ns;
}

async function expectDownload(button: Locator, file: FileInput) {
  const [download] = await Promise.all([button.page().waitForEvent("download"), button.click()]);
  expect(download.suggestedFilename()).toBe(file.name);
  expect(await readFile(await download.path())).toEqual(file.buffer);
}

async function uploadPair(owner: Page, pdf: FileInput, csv: FileInput) {
  const dialog = owner.getByRole("dialog", { name: "上传文件" });
  const launch = owner.getByRole("button", { name: "上传文件", exact: true });
  await launch.click();
  await dialog.getByText("拖放文件至此处").drop({ files: [pdf, csv] });

  // 仅中断 CSV 的第一次直传。其余请求由真实 API 和私有桶处理。
  const puts: string[] = [];
  await owner.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      const mime = request.headers()["content-type"]!;
      const firstCsv = mime === csv.mimeType && !puts.includes(mime);
      puts.push(mime);
      if (firstCsv) return route.abort();
    }
    await route.continue();
  });
  await dialog.getByRole("button", { name: /开始上传/ }).click();
  const uploaded = dialog.getByText("已上传", { exact: true });
  await expect(uploaded).toHaveCount(1);
  await dialog.getByRole("button", { name: `重试上传 ${csv.name}` }).click();
  await expect(uploaded).toHaveCount(2);
  expect(puts.toSorted()).toEqual([pdf.mimeType, csv.mimeType, csv.mimeType]);
  await owner.unrouteAll();
  await owner.keyboard.press("Escape");
  await expect(launch).toBeFocused();
}

async function pick(
  field: Locator,
  file: FileInput,
  mode: "radio" | "checkbox",
  action = "确认选择",
) {
  const open = field.getByRole("button", { name: "从文件管理选择" });
  const picker = field.page().getByRole("dialog", { name: "从文件管理选择" });
  await open.click();
  const filtered = field.page().waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/candidates") && url.searchParams.get("keyword") === file.name;
  });
  await picker.getByRole("textbox", { name: "搜索文件名" }).fill(file.name);
  expect((await filtered).status()).toBe(200);
  if (mode === "checkbox") {
    const checkbox = picker.getByRole("checkbox", { name: file.name });
    await checkbox.press("Space");
    await expect(checkbox).toBeChecked();
    await expect(checkbox).toBeFocused();
    await checkbox.press("Space");
    await expect(checkbox).not.toBeChecked();
  }
  await picker.getByText(file.name, { exact: true }).click();
  await picker.getByRole("button", { name: action, exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(open).toBeFocused();
}

async function checkedDownload(api: APIRequestContext, path: string, file: FileInput) {
  const { downloadUrl } = await json<{ downloadUrl: string }>(api.get(`${path}/download-url`));
  const object = await fetch(downloadUrl);
  expect(object.status).toBe(200);
  expect(Buffer.from(await object.arrayBuffer())).toEqual(file.buffer);
  return downloadUrl;
}

async function runCleanup(admin: APIRequestContext) {
  const { items } = await json<{ items: { id: number }[] }>(
    admin.get("/api/monitor/jobs?handlerKey=cleanup-expired-exports"),
  );
  expect(items).toHaveLength(1);
  const jobId = items[0]!.id;
  type JobLog = { id: number; status: string; finishedAt: string | null };
  const logs = async () =>
    (
      await json<{ items: JobLog[] }>(
        admin.get("/api/monitor/job-logs", { params: { jobId, triggerType: "MANUAL" } }),
      )
    ).items;
  const previous = new Set((await logs()).map((log) => log.id));
  expect(await json(admin.post(`/api/monitor/jobs/${jobId}/run`))).toMatchObject({ queued: true });
  await expect
    .poll(
      async () => {
        const current = (await logs()).find((log) => !previous.has(log.id));
        return current?.finishedAt && current.status;
      },
      { timeout: 35_000 },
    )
    .toBe("success");
}

test("独立文件可跨部门复用，隐藏引用保护原件，最后解绑按来源回收", async ({
  page: owner,
  browser,
  request: admin,
}) => {
  // 回收任务会扫描整个实例，仅在隔离环境明确允许回收时创建样本。
  test.skip(process.env.E2E_FILE_CLEANUP !== "1", "需要隔离的 PostgreSQL、Redis 和私有 RustFS");
  test.setTimeout(120_000);
  await signIn(admin);
  const editor = await browser.newPage();
  const userIds: string[] = [];
  const roleIds: number[] = [];
  try {
    const ns = await provisionUsers(admin, userIds, roleIds);
    await signIn(owner.request, ns.userAUsername, ns.userPassword);
    await signIn(editor.request, ns.userBUsername, ns.userPassword);
    await editor.setContent("<h1>Product manual</h1><p>Revision A</p>");
    const pdf = {
      name: `产品说明-${ns.suffix}.pdf`,
      mimeType: "application/pdf",
      buffer: await editor.pdf(),
    };
    const csv = {
      name: `价格-${ns.suffix}.csv`,
      mimeType: "text/csv",
      buffer: Buffer.from("id,price\n1,36"),
    };
    const row = (file: FileInput) => owner.getByRole("row").filter({ hasText: file.name });
    const files = "/api/files";
    const { manual, prices } =
      await test.step("甲拖入 PDF 和 CSV，单独重试失败的 CSV，刷新后下载核对原件", async () => {
        await owner.goto("/system/files");
        await waitForTableReady(owner);
        await uploadPair(owner, pdf, csv);
        await owner.reload();
        await waitForTableReady(owner);
        const list = await json<{ items: FileItem[]; total: number }>(owner.request.get(files));
        expect(list.total).toBe(2);
        const fileId = (file: FileInput) =>
          list.items.find((item) => item.originalName === file.name)!.id;
        for (const file of [pdf, csv]) {
          await expect(row(file)).toHaveCount(1);
          await expect(row(file)).toContainText("独立上传");
          await expect(row(file)).toContainText("未关联");
          await expectDownload(
            row(file).getByRole("button", {
              name: `下载 ${file.name} (#${fileId(file)})`,
              exact: true,
            }),
            file,
          );
        }
        return {
          manual: fileId(pdf),
          prices: fileId(csv),
        };
      });
    const local = {
      name: `库存-${ns.suffix}.csv`,
      mimeType: "text/csv",
      buffer: Buffer.from("id,stock\n2,81"),
    };
    const first = `HT-${ns.suffix}-1`;
    const second = `HT-${ns.suffix}-2`;
    const records = "/api/attachment-examples";
    const form = editor.getByRole("dialog", { name: /新建记录|编辑记录/ });
    const body = form.getByRole("group", { name: /正文/ });
    const supplements = form.getByRole("group", { name: /补充材料/ });
    const heading = (recordNo: string) =>
      editor.getByRole("heading", { name: recordNo, exact: true });
    const create = async (recordNo: string) => {
      const number = form.getByRole("textbox", { name: /业务单号/ });
      // SSR 可能先显示入口，再绑定点击事件。仅重试打开对话框，不重复填写或提交。
      await expect(async () => {
        if (!(await form.isVisible()))
          await editor.getByRole("button", { name: "新建记录" }).click();
        await expect(number).toBeEditable({ timeout: 500 });
      }).toPass({ timeout: 15_000 });
      await number.fill(recordNo);
    };
    const save = async (recordNo: string) => {
      await form.getByRole("button", { name: "保存", exact: true }).click();
      await expect(heading(recordNo)).toBeVisible();
      await editor.reload();
      await expect(heading(recordNo)).toBeVisible();
    };
    const read = (recordNo: string) =>
      json<{ body: FileItem[]; supplements: FileItem[] }>(
        editor.request.get(`${records}/${recordNo}`),
      );
    const details = (id: number) => json(editor.request.get(`${files}/${id}`));

    const stock =
      await test.step("乙混排独立文件和本地附件，保存并刷新后核对归属、顺序和关联人", async () => {
        await editor.goto("/examples/attachments");
        await create(first);
        await pick(body, pdf, "radio");
        await pick(supplements, csv, "checkbox");
        await supplements.getByText("拖放文件至此处").drop({ files: local });
        await supplements.getByRole("button", { name: `上移 ${local.name}` }).click();
        await expect(supplements.getByRole("listitem")).toContainText([local.name, csv.name]);
        await save(first);
        const saved = await read(first);
        expect(saved.body).toMatchObject([{ id: manual, originalName: pdf.name }]);
        expect(saved.supplements).toMatchObject([
          { originalName: local.name },
          { id: prices, originalName: csv.name },
        ]);
        const stock = saved.supplements[0]!.id;
        await expect(
          editor.getByRole("list", { name: "补充材料" }).getByRole("listitem"),
        ).toContainText([local.name, csv.name]);
        await expectDownload(editor.getByRole("button", { name: `下载 ${local.name}` }), local);
        for (const id of [manual, prices]) {
          expect(await details(id)).toMatchObject({
            bizType: "standalone",
            uploaderName: ns.userAName,
            deptName: ns.deptAName,
            references: [{ recordNo: first }],
            canDelete: false,
          });
        }
        expect(await details(stock)).toMatchObject({
          bizType: "general_attachment",
          uploaderName: ns.userBName,
        });
        const audit = await json<{ items: { id: number }[] }>(
          admin.get("/api/logs/audit", {
            params: { userId: userIds[1]!, action: "example:attachment:create" },
          }),
        );
        expect(audit.items).toHaveLength(1);
        expect(await json(admin.get(`/api/logs/audit/${audit.items[0]!.id}`))).toMatchObject({
          userId: userIds[1],
          statusCode: 201,
          payload: { after: { recordNo: first, body: [manual], supplements: [stock, prices] } },
        });
        return stock;
      });

    await test.step("乙先取消选择，再将同一原件用于第二条记录，列表仍只有一份原件", async () => {
      await create(second);
      await pick(body, pdf, "radio", "取消");
      await expect(body).not.toContainText(pdf.name);
      expect(await details(manual)).toMatchObject({
        referenceCount: 1,
        references: [{ recordNo: first }],
      });
      await pick(body, pdf, "radio");
      await save(second);
      expect((await read(second)).body).toMatchObject([{ id: manual }]);
      expect(await details(manual)).toMatchObject({
        referenceCount: 2,
        references: expect.arrayContaining([
          expect.objectContaining({ recordNo: first }),
          expect.objectContaining({ recordNo: second }),
        ]),
      });
      const list = await json<{ items: FileItem[]; total: number }>(editor.request.get(files));
      expect(list.total).toBe(3);
      expect(new Set(list.items.map((file) => file.id))).toEqual(new Set([manual, prices, stock]));
    });

    await test.step("甲只能看到已关联，单号、字段、数量和跳转隐藏，任何引用都阻止删除", async () => {
      await owner.reload();
      await waitForTableReady(owner);
      await expect(row(pdf)).toContainText("已关联");
      await expect(row(pdf)).not.toContainText(/附件示例|HT-/);
      await expect(row(pdf).locator('button[aria-haspopup="menu"]')).toHaveCount(0);
      const open = row(pdf).getByRole("button", {
        name: `详情 ${pdf.name} (#${manual})`,
        exact: true,
      });
      await open.press("Enter");
      const sheet = owner.getByRole("dialog", { name: "文件详情" });
      await expect(sheet).toContainText("文件仍在使用");
      await expect(sheet.getByRole("heading", { name: "关联记录", exact: true })).toBeVisible();
      await expect(sheet.getByRole("link")).toHaveCount(0);
      await expect(sheet).not.toContainText(/附件示例|正文|关联字段|HT-/);
      await owner.keyboard.press("Escape");
      await expect(open).toBeFocused();
      expect(await json(owner.request.get(`${files}/${manual}`))).toMatchObject({
        associationStatus: "linked",
        referenceCount: 0,
        references: [],
        canDelete: false,
      });
      await owner.getByRole("textbox", { name: "搜索文件名或业务单号" }).fill(first);
      await expect(owner).toHaveURL((url) => url.searchParams.get("keyword") === first);
      await expect(owner.getByText("共 0 条记录", { exact: true })).toBeVisible();
      expect((await owner.request.get(`${records}/${first}`)).status()).toBe(404);
      const rejected = await owner.request.delete(`${files}/${manual}`);
      expect(rejected.status()).toBe(409);
      expect(await rejected.text()).not.toContain(first);
    });

    const openRecord = async (recordNo: string) => {
      await editor.getByRole("textbox", { name: "按业务单号查找" }).fill(recordNo);
      await editor.getByRole("button", { name: "打开记录" }).click();
      await expect(heading(recordNo)).toBeVisible();
    };
    await test.step("乙撤销移除，再保存移除，只解除第一条记录的正文", async () => {
      await openRecord(first);
      await editor.getByRole("button", { name: "编辑", exact: true }).click();
      const remove = body.getByRole("button", { name: `移除 ${pdf.name}`, exact: true });
      await remove.click();
      await expect(body.getByText("待移除", { exact: true })).toBeVisible();
      await body.getByRole("button", { name: `撤销移除 ${pdf.name}` }).click();
      await expectDownload(body.getByRole("button", { name: `下载 ${pdf.name}` }), pdf);
      expect((await read(first)).body).toMatchObject([{ id: manual }]);
      await remove.click();
      await form.getByRole("button", { name: "保存修改" }).click();
      await expect(form).toHaveCount(0);
      await editor.reload();
      await expect(heading(first)).toBeVisible();
      await expect(editor.getByRole("list", { name: "正文" })).toHaveCount(0);
      expect(await read(first)).toMatchObject({
        body: [],
        supplements: [{ id: stock }, { id: prices }],
      });
      expect(await details(manual)).toMatchObject({
        referenceCount: 1,
        references: [{ recordNo: second }],
      });
      await openRecord(second);
      await expectDownload(editor.getByRole("button", { name: `下载 ${pdf.name}` }), pdf);
    });

    const candidates = () =>
      json<{ items: FileItem[]; total: number }>(
        editor.request.get(`${records}/supplements/candidates`),
      );
    await test.step("乙删除两条记录，回收只移除本地附件，独立文件仍能下载和选择", async () => {
      const url = await checkedDownload(
        editor.request,
        `${records}/${first}/supplements/${stock}`,
        local,
      );
      const deleteRecord = async (recordNo: string) => {
        await editor.getByRole("button", { name: "删除", exact: true }).click();
        await editor.getByRole("button", { name: "确认删除" }).click();
        await expect(heading(recordNo)).toHaveCount(0);
        expect((await editor.request.get(`${records}/${recordNo}`)).status()).toBe(404);
      };
      await deleteRecord(second);
      await openRecord(first);
      await deleteRecord(first);
      expect((await editor.request.get(`${files}/${stock}`)).status()).toBe(404);
      await runCleanup(admin);
      expect((await fetch(url)).status).toBe(404);
      expect((await editor.request.get(`${files}/${stock}`)).status()).toBe(404);
      for (const [id, file] of [
        [manual, pdf],
        [prices, csv],
      ] as const) {
        expect(await details(id)).toMatchObject({
          associationStatus: "unlinked",
          references: [],
          expiresAt: null,
          canDownload: true,
        });
        await checkedDownload(editor.request, `${files}/${id}`, file);
      }
      const choices = await candidates();
      expect(choices.total).toBe(2);
      expect(new Set(choices.items.map((file) => file.id))).toEqual(new Set([manual, prices]));
    });

    await test.step("甲确认删除后立即停止签发和选用，任务移除 PDF 对象，CSV 不受影响", async () => {
      const path = `${files}/${manual}`;
      const url = await checkedDownload(owner.request, path, pdf);
      await owner.goto("/system/files");
      await waitForTableReady(owner);
      await row(pdf)
        .getByRole("button", { name: `${pdf.name} (#${manual}) 的操作`, exact: true })
        .click();
      await owner.getByRole("menuitem", { name: "删除" }).click();
      const confirm = owner.getByRole("alertdialog");
      await expect(confirm).toContainText(pdf.name);
      await expect(confirm).toContainText("无法撤销");
      const accepted = owner.waitForResponse(
        (r) => new URL(r.url()).pathname === path && r.request().method() === "DELETE",
      );
      await confirm.getByRole("button", { name: "确认删除" }).click();
      expect((await accepted).status()).toBe(202);
      await expect(row(csv)).toBeVisible();
      await expect(row(pdf)).toHaveCount(0);
      expect((await owner.request.get(path)).status()).toBe(404);
      expect((await owner.request.get(`${path}/preview-url`)).status()).toBe(404);
      expect((await owner.request.get(`${path}/download-url`)).status()).toBe(404);
      expect(await candidates()).toMatchObject({ total: 1, items: [{ id: prices }] });
      await runCleanup(admin);
      expect((await fetch(url)).status).toBe(404);
      expect((await owner.request.get(path)).status()).toBe(404);
      await owner.reload();
      await waitForTableReady(owner);
      await expect(row(pdf)).toHaveCount(0);
      await expectDownload(
        row(csv).getByRole("button", { name: `下载 ${csv.name} (#${prices})`, exact: true }),
        csv,
      );
      expect(await candidates()).toMatchObject({ total: 1, items: [{ id: prices }] });
    });
  } finally {
    await editor.close();
    // cleaned 元数据仍引用上传者和部门。撤销测试 User 的 Session 和授权，保留审计归属。
    if (userIds.length) {
      await expect(
        await admin.post("/api/users/status", { data: { userIds, banned: true } }),
      ).toBeOK();
    }
    for (const id of userIds) {
      await expect(await admin.patch(`/api/users/${id}`, { data: { roleIds: [] } })).toBeOK();
    }
    for (const id of roleIds) await expect(await admin.delete(`/api/roles/${id}`)).toBeOK();
  }
});
