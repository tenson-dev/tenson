import { expect, test } from "@playwright/test";

import { createRunNamespace, E2EAdminFixtures, signIn } from "./helpers/fixtures";

test("部门搜索自动展示命中路径，并允许折叠、展开和恢复原视图", async ({ page }) => {
  const ns = createRunNamespace();
  const fixtures = await E2EAdminFixtures.create(ns);
  try {
    await signIn(page.request);
    const parentId = await fixtures.getRootDepartmentId();
    const created = await page.request.post("/api/departments", {
      data: { parentId, name: ns.deptAName },
    });
    await expect(created).toBeOK();
    fixtures.trackDepartment(await created.json());
    await page.goto("/system/departments");

    const child = page.getByRole("row").filter({ hasText: ns.deptAName });
    const collapse = page.getByRole("button", { name: "全部折叠" });
    await expect(page.getByRole("button", { name: /^(展开|折叠)子部门$/ }).first()).toBeVisible();
    await page.getByRole("button", { name: "全部展开" }).click();
    await expect(child).toBeVisible();
    await collapse.click();
    await expect(child).toHaveCount(0);
    const search = page.getByPlaceholder("搜索部门名称…");
    await search.fill(ns.deptAName);
    await expect(child).toBeVisible();
    await collapse.click();
    await expect(child).toHaveCount(0);
    await page.getByRole("button", { name: "全部展开" }).click();
    await expect(child).toBeVisible();
    await page.getByRole("button", { name: "折叠子部门", exact: true }).first().click();
    await expect(child).toHaveCount(0);
    await page.getByRole("button", { name: "全部展开" }).click();
    await expect(child).toBeVisible();
    await search.clear();
    await expect(child).toHaveCount(0);
  } finally {
    await fixtures.cleanup();
    await fixtures.dispose();
  }
});
