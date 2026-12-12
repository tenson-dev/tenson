// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createAgent } from "@ui-sdk/react/agent";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS } from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { publicSettingsDefaults } from "@workspace/shared/settings";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { captureDownloads } from "../../../test-utils/downloads";
import { bindTestRegionalPreferences } from "../../../test-utils/regional-preferences";
import { loadAdminMessages } from "../../i18n/messages";
import { type AuthzMe, AuthzProvider } from "../../lib/authz";
import { Route } from "../../routes/_dashboard/system/files";

// 静态客户端在模块初始化时读取 fetch。保留真实路由、权限守卫及表格，仅替换 HTTP 响应。
const fetchRequest = vi.hoisted(() => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
});

const root = createRootRoute();
const agent = createAgent();
const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
const files = Route.update({
  path: "/system/files",
  getParentRoute: () => dashboard,
} as Parameters<typeof Route.update>[0]);
const forbidden = createRoute({ getParentRoute: () => root, path: "/403", component: () => "403" });
const routeTree = root.addChildren([dashboard.addChildren([files]), forbidden]);

let mount: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchRequest.mockReset());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  mount = createRoot(host);
  return bindTestRegionalPreferences();
});

afterEach(async () => {
  await act(async () => mount.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderFiles(
  permissions: AuthzMe["permissions"],
  {
    locale = "zh-CN",
    timezone = "Asia/Shanghai",
    search = "",
  }: { locale?: Locale; timezone?: string; search?: string } = {},
) {
  const authz: AuthzMe = {
    userId: "reader",
    deptId: 1,
    deptName: "采购部",
    deptPath: "1",
    roleCodes: [],
    permissions,
    dataScopes: [],
    isSuperAdmin: false,
  };
  const messages = await loadAdminMessages(locale);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/system/files" + search] }),
    context: {
      authz,
      regional: { locale, timezone, messages },
      publicSettings: publicSettingsDefaults,
    },
    routeTree,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await router.load();
  await act(async () =>
    mount.render(
      <QueryClientProvider client={client}>
        <AuthzProvider initialAuthz={authz}>
          <UiLocaleProvider locale={locale}>
            <IntlProvider locale={locale} messages={messages} timeZone={timezone}>
              <RouterProvider router={router} />
            </IntlProvider>
          </UiLocaleProvider>
        </AuthzProvider>
      </QueryClientProvider>,
    ),
  );
}

it("redirects a User without list permission to /403 before requesting any files", async () => {
  await renderFiles([PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  expect(host.textContent).toBe("403");
  expect(fetchRequest).not.toHaveBeenCalled();
});

const example: ApiComponents["schemas"]["FileListItem"] = {
  id: 7,
  originalName: "设备报价单.xlsx",
  sizeBytes: 1536,
  uploaderName: "林悦",
  createdAt: "2026-12-12T00:33:00.000Z",
  associationStatus: "linked",
  reference: { entityName: "示例单据", recordNo: "HT-2026-0186" },
  canDownload: false,
};

function list(items = [example]) {
  return Response.json({
    page: 1,
    pageSize: 10,
    items,
    total: items.length,
  } satisfies ApiComponents["schemas"]["ListFilesResponse"]);
}

async function waitForView(assertion: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assertion();
  });
}

it("lists ten files per page, newest first, with only the visible record and local upload time", async () => {
  fetchRequest.mockImplementation(async () =>
    list([
      example,
      {
        ...example,
        id: 8,
        originalName: "补充.pdf",
        associationStatus: "unlinked",
        reference: null,
      },
      {
        ...example,
        id: 9,
        originalName: "作废.txt",
        associationStatus: "pending_cleanup",
        reference: null,
      },
    ]),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ]);
  await waitForView(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  const request = new URL((fetchRequest.mock.calls[0]![0] as Request).url);
  expect(request.pathname).toBe("/api/files");
  expect(Object.fromEntries(request.searchParams)).toEqual({
    page: "1",
    pageSize: "10",
    sortBy: "createdAt",
    sortOrder: "desc",
  });
  expect(host.querySelector("h1")?.textContent).toBe("文件管理");
  expect(host.querySelector('th[aria-sort="descending"]')?.textContent).toContain("上传时间");
  const rows = Array.from(host.querySelectorAll("tbody tr")).map((row) =>
    Array.from(row.querySelectorAll("td"), (cell) => cell.textContent),
  );
  expect(rows[0]?.slice(0, 5)).toEqual([
    "设备报价单.xlsx1.50 KB",
    "示例单据HT-2026-0186",
    "已关联",
    "林悦",
    expect.stringContaining("08:33"),
  ]);
  expect(host.querySelector("tbody")?.textContent).not.toContain("下载");
  expect(rows[1]?.slice(1, 3)).toEqual(["—", "未关联"]);
  expect(rows[2]?.slice(1, 3)).toEqual(["—", "待清理"]);
});

it("requests the original only when Download is pressed on an authorized linked row", async () => {
  const links = captureDownloads();
  const paths: string[] = [];
  fetchRequest.mockImplementation(async (request) => {
    const path = new URL((request as Request).url).pathname;
    paths.push(path);
    if (path === "/api/files") {
      return list([
        { ...example, canDownload: true },
        {
          ...example,
          id: 9,
          originalName: "draft.pdf",
          associationStatus: "unlinked",
          reference: null,
        },
        {
          ...example,
          id: 10,
          originalName: "old.pdf",
          associationStatus: "pending_cleanup",
          reference: null,
        },
      ]);
    }
    return Response.json({
      fileId: 7,
      fileName: example.originalName,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sizeBytes: 1536,
      downloadUrl: "https://storage.example/quote",
      expiresAt: "2026-12-12T00:38:00.000Z",
      expiresInSeconds: 300,
    } satisfies ApiComponents["schemas"]["FileDownloadUrlResponse"]);
  });
  await renderFiles(
    [
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    ],
    { locale: "en-US" },
  );
  await waitForView(() =>
    expect(host.querySelector("tbody")?.textContent).toContain("Pending cleanup"),
  );
  expect(paths).toEqual(["/api/files"]);
  const downloads = agent.snapshot().filter((item) => !item.offPage && item.label === "Download");
  expect(downloads).toHaveLength(1);
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: downloads[0]!.ref, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(paths).toEqual(["/api/files", "/api/files/7/download-url"]);
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/quote"]);
  expect(links[0]?.relList.contains("noopener")).toBe(true);
  expect(links[0]?.relList.contains("noreferrer")).toBe(true);
});

it("preserves the selected file type, status and day boundaries when searching by record number", async () => {
  const requested: URLSearchParams[] = [];
  fetchRequest.mockImplementation(async (request) => {
    const { searchParams } = new URL((request as Request).url);
    requested.push(searchParams);
    return Response.json({
      page: Number(searchParams.get("page")),
      pageSize: 10,
      total: 12,
      items: [example],
    });
  });
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ], {
    locale: "ja-JP",
    timezone: "America/New_York",
    search:
      "?page=2&fileType=.xlsx&associationStatus=linked&startAt=2026-03-08T05:00:00.000Z&endBefore=2026-03-09T04:00:00.000Z",
  });
  await waitForView(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  expect(host.textContent).toContain("ファイル管理");
  expect(host.textContent).toContain("XLSX");
  expect(host.textContent).toContain("関連付け済み");
  const input = agent
    .snapshot()
    .find((item) => !item.offPage && item.label === "ファイル名または伝票番号で検索");
  expect(input).toBeDefined();
  // 受控搜索框需要先让 React 提交输入值，ui-sdk 才能回读。
  let change!: ReturnType<typeof agent.act>;
  await act(async () => {
    change = agent.act({ steps: [{ ref: input!.ref, action: "setValue", args: ["HT-2026"] }] });
  });
  const result = await change;
  expect(result.ok, result.error?.message).toBe(true);
  await waitForView(() =>
    expect(Object.fromEntries(requested.at(-1)!)).toEqual({
      page: "1",
      pageSize: "10",
      sortBy: "createdAt",
      sortOrder: "desc",
      keyword: "HT-2026",
      fileType: ".xlsx",
      associationStatus: "linked",
      startAt: "2026-03-08T05:00:00.000Z",
      endBefore: "2026-03-09T04:00:00.000Z",
    }),
  );
});

it("filters Today from local midnight to the next midnight across the spring Time Zone change", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-09T02:00:00Z"));
  const requested: URLSearchParams[] = [];
  fetchRequest.mockImplementation(async (request) => {
    requested.push(new URL((request as Request).url).searchParams);
    return list();
  });
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ], {
    timezone: "America/New_York",
  });
  await waitForView(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="按上传时间筛选"]');
  expect(trigger).not.toBeNull();
  await act(async () => trigger!.click());
  const today = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "今天",
  );
  expect(today).toBeDefined();
  await act(async () => today!.click());
  await waitForView(() =>
    expect(Object.fromEntries(requested.at(-1)!)).toMatchObject({
      startAt: "2026-03-08T05:00:00.000Z",
      endBefore: "2026-03-09T04:00:00.000Z",
    }),
  );
});

it("shows access denied when the server has already revoked a previously granted file list permission", async () => {
  fetchRequest.mockImplementation(async () =>
    Response.json({ code: "FORBIDDEN", message: "无权访问" }, { status: 403 }),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST]);
  await waitForView(() => expect(host.textContent).toBe("403"));
});

it("reports a failed query separately from an empty result after retrying", async () => {
  fetchRequest
    .mockImplementationOnce(async () =>
      Response.json({ code: "SERVICE_UNAVAILABLE", message: "临时不可用" }, { status: 503 }),
    )
    .mockImplementation(async () => list([]));
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST]);
  await waitForView(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("文件列表加载失败"),
  );
  expect(host.textContent).not.toContain("暂无数据");
  expect(host.textContent).not.toContain("共 0 条记录");
  const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button');
  expect(retry?.textContent).toBe("重试");
  await act(async () => retry!.click());
  await waitForView(() => expect(host.textContent).toContain("暂无数据"));
  expect(host.textContent).toContain("共 0 条记录");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
