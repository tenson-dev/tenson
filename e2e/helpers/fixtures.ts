import { existsSync } from "node:fs";

import { type APIRequestContext, expect, type Locator, type Page, request } from "@playwright/test";

// Playwright does not load the development Mailpit URL or test credentials from .env.
const envFile = new URL("../../.env", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const E2E_CONFIG = {
  baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
  adminUsername: process.env.E2E_ADMIN_USERNAME ?? "admin",
  adminPassword: process.env.E2E_ADMIN_PASSWORD ?? "Aa123456!",
} as const;

export const E2E_ZH_CN = { locale: "zh-CN", timezoneId: "Asia/Shanghai" } as const;

export interface RunNamespace {
  readonly suffix: string;
  readonly prefix: string;
  readonly deptAName: string;
  readonly deptBName: string;
  readonly roleCode: string;
  readonly roleName: string;
  readonly userAUsername: string;
  readonly userAName: string;
  readonly userAEmail: string;
  readonly userBUsername: string;
  readonly userBName: string;
  readonly userBEmail: string;
  readonly userPassword: string;
}

/**
 * Generates a collision-free per-run namespace respecting API username (<=30 chars)
 * and Role code (`/^[a-zA-Z][a-zA-Z0-9_-]*$/`, <=64 chars) validation rules.
 */
export function createRunNamespace(): RunNamespace {
  const timePart = Date.now().toString(36).slice(-5);
  const randPart = Math.random().toString(36).slice(2, 6);
  const suffix = `${timePart}${randPart}`;
  const prefix = `e2e_${suffix}`;

  return {
    suffix,
    prefix,
    deptAName: `E2E研发部A_${suffix}`,
    deptBName: `E2E测试部B_${suffix}`,
    roleCode: `${prefix}_dept`,
    roleName: `E2E部门访客_${suffix}`,
    userAUsername: `${prefix}_a`,
    userAName: `E2E用户A_${suffix}`,
    userAEmail: `${prefix}_a@e2e.example.test`,
    userBUsername: `${prefix}_b`,
    userBName: `E2E用户B_${suffix}`,
    userBEmail: `${prefix}_b@e2e.example.test`,
    userPassword: `E2ePass!${suffix}`,
  };
}

export interface TrackedUserRecord {
  readonly id: string;
  readonly username: string;
  readonly isSuperAdmin?: boolean;
}

export interface TrackedRoleRecord {
  readonly id: number;
  readonly code?: string;
}

export interface TrackedDepartmentRecord {
  readonly id: number;
  readonly parentId?: number | null;
  readonly path?: string;
}

interface PaginatedResponse<T> {
  readonly items: T[];
  readonly total: number;
}

interface DepartmentListResponse {
  readonly items: Array<{
    readonly id: number;
    readonly parentId: number | null;
    readonly name: string;
    readonly path: string;
  }>;
}

/**
 * Deterministic Super Admin API fixture manager handling authenticated setup/teardown
 * in strict dependency order (Users -> Roles -> Departments) while protecting seeded
 * Super Admin and root Department records.
 */
export class E2EAdminFixtures {
  private readonly apiContext: APIRequestContext;
  private readonly namespace: RunNamespace;
  private readonly trackedUserIds = new Set<string>();
  private readonly trackedRoleIds = new Set<number>();
  private readonly trackedDeptIds: number[] = [];
  private rootDeptId: number | null = null;
  private authenticated = false;

  private constructor(apiContext: APIRequestContext, namespace: RunNamespace) {
    this.apiContext = apiContext;
    this.namespace = namespace;
  }

  static async create(
    namespace: RunNamespace,
    baseURL = E2E_CONFIG.baseURL,
  ): Promise<E2EAdminFixtures> {
    const apiContext = await request.newContext({
      baseURL,
      ignoreHTTPSErrors: true,
    });
    const manager = new E2EAdminFixtures(apiContext, namespace);
    await manager.ensureAuthenticated();
    return manager;
  }

  async ensureAuthenticated(): Promise<void> {
    if (this.authenticated) {
      return;
    }
    const response = await this.apiContext.post("/api/auth/sign-in", {
      data: {
        username: E2E_CONFIG.adminUsername,
        password: E2E_CONFIG.adminPassword,
      },
    });
    if (!response.ok()) {
      const body = await response.text();
      throw new Error(`Super Admin fixture sign-in failed (HTTP ${response.status()}): ${body}`);
    }
    this.authenticated = true;
  }

  async getRootDepartmentId(): Promise<number> {
    if (this.rootDeptId !== null) {
      return this.rootDeptId;
    }
    await this.ensureAuthenticated();
    const res = await this.apiContext.get("/api/departments");
    expect(res.ok(), `GET /api/departments failed with HTTP ${res.status()}`).toBe(true);
    const data = (await res.json()) as DepartmentListResponse;
    const root = data.items.find((item) => item.parentId === null);
    if (!root) {
      throw new Error("Root Department not found; run db:seed before executing E2E tests");
    }
    this.rootDeptId = root.id;
    return root.id;
  }

  trackUser(user: TrackedUserRecord): void {
    if (user.isSuperAdmin || user.username === E2E_CONFIG.adminUsername) {
      return;
    }
    this.trackedUserIds.add(user.id);
  }

  async provisionUser({
    roleIds = [],
    ...user
  }: {
    username: string;
    name: string;
    email: string;
    password: string;
    roleIds?: readonly number[];
  }) {
    const response = await this.apiContext.post("/api/users", {
      data: { ...user, deptId: await this.getRootDepartmentId(), roleIds },
    });
    expect(response.status(), "User fixture creation").toBe(201);
    const created = (await response.json()) as TrackedUserRecord & { readonly createdAt: string };
    this.trackUser(created);
    return created;
  }

  trackRole(role: TrackedRoleRecord): void {
    if (role.code === "super_admin") {
      return;
    }
    this.trackedRoleIds.add(role.id);
  }

  trackDepartment(dept: TrackedDepartmentRecord): void {
    if (dept.parentId === null || dept.id === this.rootDeptId) {
      return;
    }
    if (!this.trackedDeptIds.includes(dept.id)) {
      this.trackedDeptIds.push(dept.id);
    }
  }

  private async sweepNamespaceLeftovers(): Promise<void> {
    const usersRes = await this.apiContext.get("/api/users", {
      params: { keyword: this.namespace.prefix, page: 1, pageSize: 100 },
    });
    if (usersRes.ok()) {
      const usersData = (await usersRes.json()) as PaginatedResponse<{
        id: string;
        username: string;
        isSuperAdmin: boolean;
      }>;
      for (const user of usersData.items) {
        if (
          !user.isSuperAdmin &&
          user.username !== E2E_CONFIG.adminUsername &&
          user.username.startsWith(this.namespace.prefix)
        ) {
          this.trackedUserIds.add(user.id);
        }
      }
    }

    const rolesRes = await this.apiContext.get("/api/roles", {
      params: { keyword: this.namespace.prefix, page: 1, pageSize: 100 },
    });
    if (rolesRes.ok()) {
      const rolesData = (await rolesRes.json()) as PaginatedResponse<{
        id: number;
        code: string;
      }>;
      for (const role of rolesData.items) {
        if (role.code !== "super_admin" && role.code.startsWith(this.namespace.prefix)) {
          this.trackedRoleIds.add(role.id);
        }
      }
    }

    const deptsRes = await this.apiContext.get("/api/departments", {
      params: { keyword: this.namespace.suffix },
    });
    if (deptsRes.ok()) {
      const deptsData = (await deptsRes.json()) as DepartmentListResponse;
      const sorted = [...deptsData.items].sort(
        (a, b) => b.path.split(".").length - a.path.split(".").length,
      );
      for (const dept of sorted) {
        if (dept.parentId !== null && dept.name.includes(this.namespace.suffix)) {
          this.trackDepartment(dept);
        }
      }
    }
  }

  async cleanup(): Promise<void> {
    await this.ensureAuthenticated();
    await this.sweepNamespaceLeftovers();

    // Archived Users retain their Department. Move fixtures out of temporary Departments first.
    for (const userId of this.trackedUserIds) {
      const path = `/api/users/${encodeURIComponent(userId)}`;
      if (this.trackedDeptIds.length) {
        const moved = await this.apiContext.patch(path, {
          data: { deptId: await this.getRootDepartmentId() },
        });
        if (moved.status() === 404) continue;
        await expect(moved).toBeOK();
      }
      const res = await this.apiContext.delete(path);
      if (!res.ok() && res.status() !== 404) {
        throw new Error(`Failed to cleanup test User ${userId}: HTTP ${res.status()}`);
      }
    }
    this.trackedUserIds.clear();

    // 2. Delete test Roles after Users are unbound.
    for (const roleId of this.trackedRoleIds) {
      const res = await this.apiContext.delete(`/api/roles/${roleId}`);
      if (!res.ok() && res.status() !== 404) {
        throw new Error(`Failed to cleanup test Role ${roleId}: HTTP ${res.status()}`);
      }
    }
    this.trackedRoleIds.clear();

    // 3. Delete test Departments in reverse order (leaves before ancestors).
    for (const deptId of [...this.trackedDeptIds].reverse()) {
      const res = await this.apiContext.delete(`/api/departments/${deptId}`);
      if (!res.ok() && res.status() !== 404) {
        throw new Error(`Failed to cleanup test Department ${deptId}: HTTP ${res.status()}`);
      }
    }
    this.trackedDeptIds.length = 0;
  }

  async dispose(): Promise<void> {
    await this.apiContext.dispose();
  }
}

export async function waitForTableReady(page: Page): Promise<void> {
  // SSR 先渲染骨架行，分页摘要只在列表加载完成且页码校正结束后显示。
  await page
    .getByText(/^(?:显示第 [\d,]+–[\d,]+ 条，共 [\d,]+ 条|共 0 条记录)$/)
    .waitFor({ state: "visible" });
}

export async function openMenu(trigger: Locator): Promise<void> {
  // SSR exposes the trigger before React connects its handlers.
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true", { timeout: 500 });
  }).toPass({ timeout: 15_000 });
}

export async function confirmDiscard(page: Page) {
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "放弃改动", exact: true })
    .click();
}

export async function selectAccountSection(page: Page, name: string) {
  await selectTab(page.getByRole("tab", { name, exact: true }));
}

export async function selectTab(tab: Locator) {
  // The server renders the tabs before their handlers can select a panel.
  await expect(async () => {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 500 });
  }).toPass({ timeout: 15_000 });
}

export async function openLoginPage(page: Page): Promise<void> {
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  const language = page.getByRole("button", { name: "语言", exact: true });
  await openMenu(language);
  await page.keyboard.press("Escape");
  await expect(language).toHaveAttribute("aria-expanded", "false");
}

export async function loginViaUI(
  page: Page,
  credentials: { readonly username: string; readonly password: string },
): Promise<void> {
  await openLoginPage(page);
  await page.locator("#login-username").fill(credentials.username);
  await page.locator("#login-password").fill(credentials.password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(page.getByRole("navigation", { name: "后台导航" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /你好，|Welcome back,|こんにちは、/ }),
  ).toBeVisible();
}

export async function signIn(
  request: APIRequestContext,
  username = E2E_CONFIG.adminUsername,
  password = E2E_CONFIG.adminPassword,
) {
  await expect(await request.post("/api/auth/sign-in", { data: { username, password } })).toBeOK();
}
