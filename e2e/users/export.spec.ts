import { type Download, expect, type Page, test } from "@playwright/test";

import {
  createRunNamespace,
  E2EAdminFixtures,
  signIn,
  waitForTableReady,
} from "../helpers/fixtures";
import { readExportWorkbook } from "../helpers/workbook";

const threshold = Number(process.env.SYNC_EXPORT_MAX_ROWS ?? "1");
const timestamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

async function changeView(page: Page, action: "move" | "hide") {
  await page.getByRole("button", { name: "视图设置", exact: true }).click();
  const view = page.getByRole("dialog", { name: "视图设置", exact: true });
  if (action === "move") {
    await view.getByRole("button", { name: "上移「姓名」列", exact: true }).click();
    await view.getByRole("checkbox", { name: "创建时间", exact: true }).click();
  } else {
    await view.getByRole("checkbox", { name: "用户名", exact: true }).click();
  }
  await page.keyboard.press("Escape");
  await expect(view).toBeHidden();
}

async function downloadJob(page: Page, job: { id: number; fileName: string }) {
  await page.getByRole("button", { name: /我的导出记录/ }).click();
  const center = page.getByRole("dialog", { name: "我的导出记录" });
  const card = center.getByTestId(`export-job-${job.id}`);
  await expect(card).toContainText("已完成", { timeout: 20_000 });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    card.getByRole("button", { name: "受控下载" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(job.fileName);
  await page.keyboard.press("Escape");
  await expect(center).toBeHidden();
  return download;
}

test("用户管理跨页勾选后按排序和表格视图导出四种行列组合", async ({ page }) => {
  test.setTimeout(120_000);
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  try {
    await signIn(page.request);
    const response = await page.request.get("/api/exports");
    expect(await response.json(), "API 和 Playwright 应使用相同的同步阈值").toMatchObject({
      syncExportMaxRows: threshold,
    });
    const roleResponse = await page.request.post("/api/roles", {
      data: { name: ns.roleName, code: ns.roleCode },
    });
    await expect(roleResponse).toBeOK();
    const role = (await roleResponse.json()) as { id: number; code: string };
    fixtures.trackRole(role);
    const users = [];
    for (const suffix of "abcdefghijk") {
      const username = `${ns.prefix}_${suffix}`;
      const name = `测试用户${suffix}`;
      const email = username + "@e2e.example.test";
      const user = await fixtures.provisionUser({
        username,
        name,
        email,
        password: ns.userPassword,
        roleIds: [role.id],
      });
      users.push({ ...user, username, name, email });
    }
    const first = users[0]!;
    const fourth = users[3]!;
    const phone = "139" + Date.now().toString().slice(-8);
    await expect(await page.request.patch(`/api/users/${first.id}`, { data: { phone } })).toBeOK();
    await expect(
      await page.request.post(`/api/users/${fourth.id}/status`, { data: { banned: true } }),
    ).toBeOK();
    const row = (username: string) =>
      page.getByRole("checkbox", { name: `选择用户「${username}」`, exact: true });
    const button = (name: string) => page.getByRole("button", { name, exact: true });

    await page.goto(`/system/users?keyword=${ns.prefix}&pageSize=2&sortBy=username&sortOrder=asc`);
    await waitForTableReady(page);
    await row(first.username).click();
    await button("下一页").click();
    await row(fourth.username).click();
    await expect(page.getByText("共选中 2 项，本页 1 项")).toBeVisible();
    await button("用户名").click();
    await expect(page).toHaveURL(/sortOrder=desc/);
    await page.getByRole("combobox", { name: "每页条数" }).click();
    await page.getByRole("option", { name: "10", exact: true }).click();
    await expect(page).toHaveURL(/pageSize=10/);
    await expect(row(fourth.username)).toBeChecked();
    await button("下一页").click();
    await expect(row(first.username)).toBeChecked();
    await expect(page.getByText("共选中 2 项，本页 1 项")).toBeVisible();
    await changeView(page, "move");

    const filters = { keyword: ns.prefix, sortBy: "username", sortOrder: "desc" };
    const standardHeaders = [
      "用户名",
      "姓名",
      "邮箱",
      "手机号",
      "所属部门",
      "角色",
      "状态",
      "创建时间",
    ];
    for (const selected of [false, true]) {
      const expectedUsers = selected ? [fourth, first] : users.toReversed();
      const rows = selected
        ? { kind: "selected", ids: [first.id, fourth.id] }
        : { kind: "filtered" };
      const title = selected ? "导出已选 2 条" : "导出筛选结果";
      const ids = selected
        ? ["name", "phoneMasked", "deptName", "roles", "status"]
        : ["name", "username", "phoneMasked", "deptName", "roles", "status"];
      for (const visible of [false, true]) {
        await button(title).click();
        const dialog = page.getByRole("dialog", { name: title, exact: true });
        await expect(dialog.getByRole("radio", { name: "标准列" })).toBeChecked();
        if (visible) await dialog.getByRole("radio", { name: "当前可见列" }).click();
        const sync = expectedUsers.length <= threshold;
        const direct = sync ? page.waitForEvent("download") : undefined;
        const [exportResponse] = await Promise.all([
          page.waitForResponse(
            (res) => res.url().endsWith("/api/users/export") && res.request().method() === "POST",
          ),
          dialog.getByRole("button", { name: "确认导出" }).click(),
        ]);
        expect(exportResponse.status()).toBe(sync ? 200 : 202);
        expect(exportResponse.request().postDataJSON()).toEqual({
          filters,
          rows,
          columns: visible ? { kind: "visible", ids } : { kind: "standard" },
        });
        await expect(dialog).toBeHidden();
        // 改动视图后再从导出中心领取文件，已提交的列仍按当时的视图展开。
        if (!selected && visible) await changeView(page, "hide");
        let download: Download;
        if (direct) {
          download = await direct;
        } else {
          const { job } = (await exportResponse.json()) as {
            job: { id: number; fileName: string };
          };
          download = await downloadJob(page, job);
        }
        expect(download.suggestedFilename()).toMatch(/^用户列表_\d{8}_\d{6}\.xlsx$/u);
        const book = await readExportWorkbook(download);
        const order = visible
          ? selected
            ? [1, 3, 4, 5, 6]
            : [1, 0, 2, 3, 4, 5, 6]
          : [0, 1, 2, 3, 4, 5, 6, 7];
        expect(book).toEqual({
          sheetName: "用户列表",
          headers: order.map((index) => standardHeaders[index]),
          rows: expectedUsers.map((user) => {
            const values = [
              user.username,
              user.name,
              user.email,
              user.id === first.id ? "139****" + phone.slice(-4) : "",
              "总公司",
              ns.roleName,
              user.id === fourth.id ? "停用" : "正常",
              timestamp.format(new Date(user.createdAt)),
            ];
            return order.map((index) => values[index]);
          }),
        });
      }
    }
    await expect(button("导出已选 2 条")).toBeVisible();
    await page
      .getByPlaceholder("搜索用户名、姓名、邮箱或含国际区号的完整手机号…")
      .fill(first.username);
    await expect(page).toHaveURL(new RegExp(`keyword=${first.username}`));
    await expect(button("导出已选 2 条")).toHaveCount(0);
    await expect(row(first.username)).not.toBeChecked();
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});
