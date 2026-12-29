// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { publicSettingsDefaults } from "@tenson/shared/settings";
import { Toaster } from "@tenson/ui/components/toast";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import {
  act,
  fireEvent,
  cleanup,
  render as renderView,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAgent } from "@ui-sdk/react/agent";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { loadAdminMessages } from "@/i18n/messages";
import { createQueryClient } from "@/lib/api/query-client";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";
import { Route as AttachmentRoute } from "@/routes/_dashboard/examples/attachments";
import { Route } from "@/routes/_dashboard/system/files";

import { captureDownloads } from "../../support/downloads";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls, presignedUpload } = await vi.hoisted(
  () => import("../../support/api-server"),
);
let user: ReturnType<typeof userEvent.setup>;

const root = createRootRoute();
let approveDeletion = false;
const agent = createAgent({ allow: (step) => !step.confirm || approveDeletion });
const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
const files = Route.update({
  path: "/system/files",
  getParentRoute: () => dashboard,
} as Parameters<typeof Route.update>[0]);
const forbidden = createRoute({ getParentRoute: () => root, path: "/403", component: () => "403" });
const record = AttachmentRoute.update({
  path: "/examples/attachments",
  getParentRoute: () => dashboard,
} as Parameters<typeof AttachmentRoute.update>[0]);
const routeTree = root.addChildren([dashboard.addChildren([files, record]), forbidden]);

let host: HTMLDivElement;

beforeEach(() => {
  approveDeletion = false;
  vi.stubEnv("VITE_ENABLE_DEMO_MODULES", "true");
  user = userEvent.setup();
  host = document.createElement("div");
  document.body.append(host);
  return bindTestRegionalPreferences();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function renderFiles(
  permissions: AuthzMe["permissions"],
  {
    locale = "zh-CN",
    timezone = "Asia/Shanghai",
    search = "",
    dataScopes = [],
  }: {
    locale?: Locale;
    timezone?: string;
    search?: string;
    dataScopes?: AuthzMe["dataScopes"];
  } = {},
) {
  const authz: AuthzMe = {
    userId: "reader",
    deptId: 1,
    deptName: "采购部",
    deptPath: "1",
    roleCodes: [],
    permissions,
    dataScopes,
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
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  await router.load();
  const view = (snapshot: AuthzMe) => (
    <QueryClientProvider client={client}>
      <AuthzProvider initialAuthz={snapshot}>
        <UiLocaleProvider locale={locale}>
          <IntlProvider locale={locale} messages={messages} timeZone={timezone}>
            <RouterProvider router={router} />
            <Toaster />
          </IntlProvider>
        </UiLocaleProvider>
      </AuthzProvider>
    </QueryClientProvider>
  );
  const { rerender } = renderView(view(authz), { container: host });
  return {
    router,
    refresh: (snapshot: Partial<AuthzMe>) => rerender(view({ ...authz, ...snapshot })),
  };
}

it("redirects a User without list permission to /403 before requesting any files", async () => {
  await renderFiles([PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  expect(host.textContent).toBe("403");
  expect(calls).toHaveLength(0);
});

const example: ApiComponents["schemas"]["FileListItem"] = {
  id: 7,
  bizType: "general_attachment",
  expiresAt: null,
  originalName: "设备报价单.xlsx",
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  sizeBytes: 1536,
  uploaderName: "林悦",
  uploaderArchived: false,
  createdAt: "2026-12-12T00:33:00.000Z",
  associationStatus: "linked",
  reference: { entityName: "示例单据", recordNo: "HT-2026-0186" },
  canDownload: false,
  canDelete: false,
};

const filePath = "/api/files/{id}";
const downloadPath = "/api/files/{id}/download-url";
const recordPath = "/api/attachment-examples/{recordNo}";
const paths = () => calls.map((r) => new URL(r.url).pathname);
function list(items = [example]) {
  return Response.json({
    page: 1,
    pageSize: 10,
    items,
    total: items.length,
  } satisfies ApiComponents["schemas"]["ListFilesResponse"]);
}

it("lists ten files per page, newest first, with only the visible record and local upload time", async () => {
  server.use(
    api.get("/api/files", () =>
      list([
        example,
        {
          ...example,
          id: 8,
          bizType: "standalone",
          originalName: "补充.pdf",
          associationStatus: "unlinked",
          reference: null,
        },
      ]),
    ),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ]);
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  const request = new URL(calls[0]!.url);
  expect(request.pathname).toBe("/api/files");
  expect(Object.fromEntries(request.searchParams)).toEqual({
    page: "1",
    pageSize: "10",
    sortBy: "createdAt",
    sortOrder: "desc",
  });
  expect(host.querySelector("h1")?.textContent).toBe("文件管理");
  expect(host.textContent).not.toContain("上传文件");
  expect(host.querySelector('th[aria-sort="descending"]')?.textContent).toContain("上传时间");
  const rows = Array.from(host.querySelectorAll("tbody tr")).map((row) =>
    Array.from(row.querySelectorAll("td"), (cell) => cell.textContent),
  );
  expect(host.querySelector("thead")?.textContent).toContain("文件来源");
  expect(rows[0]?.slice(0, 6)).toEqual([
    "设备报价单.xlsx1.50 KB",
    "业务附件",
    "示例单据HT-2026-0186",
    "已关联",
    "林悦",
    expect.stringContaining("08:33"),
  ]);
  expect(host.querySelector("tbody")?.textContent).not.toContain("下载");
  expect(rows[1]?.slice(1, 4)).toEqual(["独立上传", "—", "未关联"]);
  expect(host.querySelector("thead")?.textContent).toContain("关联状态");
});

it("offers only linked and unlinked as File Association Status filters", async () => {
  server.use(api.get("/api/files", () => list()));
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST]);
  await user.click(await screen.findByRole("button", { name: "关联状态" }));
  const states = await screen.findAllByRole("menuitemradio");
  expect(states.map((state) => state.textContent)).toEqual(["已关联", "未关联"]);
});

it("requests the original only when Download is pressed on an authorized linked row", async () => {
  const links = captureDownloads();
  server.use(
    api.get("/api/files", () =>
      list([
        { ...example, canDownload: true },
        {
          ...example,
          id: 9,
          originalName: "draft.pdf",
          associationStatus: "unlinked",
          reference: null,
        },
      ]),
    ),
    api.get(downloadPath, ({ response }) =>
      response(200).json({
        fileId: 7,
        fileName: example.originalName,
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 1536,
        downloadUrl: "https://storage.example/quote",
        expiresAt: "2026-12-12T00:38:00.000Z",
        expiresInSeconds: 300,
      } satisfies ApiComponents["schemas"]["FileDownloadUrlResponse"]),
    ),
  );
  await renderFiles(
    [
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    ],
    { locale: "en-US" },
  );
  await waitFor(() => expect(host.querySelector("tbody")?.textContent).toContain("draft.pdf"));
  expect(paths()).toEqual(["/api/files"]);
  const downloads = agent
    .snapshot()
    .filter((item) => !item.offPage && /^Download(?: |$)/.test(item.label ?? ""));
  expect(downloads.map((item) => item.label)).toEqual(["Download 设备报价单.xlsx (#7)"]);
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: downloads[0]!.ref, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(paths()).toEqual(["/api/files", "/api/files/7/download-url"]);
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/quote"]);
  expect(links[0]?.relList.contains("noopener")).toBe(true);
  expect(links[0]?.relList.contains("noreferrer")).toBe(true);
});

it("restores a page with a file source, type, status and local dates and preserves them when searching by record number", async () => {
  const requested: URLSearchParams[] = [];
  server.use(
    api.get("/api/files", ({ request, response }) => {
      const { searchParams } = new URL(request.url);
      requested.push(searchParams);
      return response(200).json({
        page: Number(searchParams.get("page")),
        pageSize: 10,
        total: 12,
        items: [example],
      });
    }),
  );
  const { router } = await renderFiles(
    [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ],
    {
      locale: "ja-JP",
      timezone: "America/New_York",
      search:
        "?page=2&bizType=general_attachment&fileType=.xlsx&associationStatus=linked&startAt=2026-03-08T05:00:00.000Z&endBefore=2026-03-09T04:00:00.000Z",
    },
  );
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  expect(host.textContent).toContain("ファイル管理");
  expect(Object.fromEntries(requested[0]!)).toMatchObject({
    page: "2",
    bizType: "general_attachment",
  });
  expect(host.textContent).toContain("ファイルの登録元業務添付ファイル");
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
  // 输入回读完成时搜索还在防抖，等路由收到关键词后再检查列表请求。
  await act(async () => {
    const result = await change;
    expect(result.ok, result.error?.message).toBe(true);
    await vi.waitFor(() =>
      expect(router.state.location.search).toMatchObject({ keyword: "HT-2026" }),
    );
  });
  await waitFor(() =>
    expect(Object.fromEntries(requested.at(-1)!)).toEqual({
      page: "1",
      pageSize: "10",
      sortBy: "createdAt",
      sortOrder: "desc",
      keyword: "HT-2026",
      bizType: "general_attachment",
      fileType: ".xlsx",
      associationStatus: "linked",
      startAt: "2026-03-08T05:00:00.000Z",
      endBefore: "2026-03-09T04:00:00.000Z",
    }),
  );
});

it("keeps the selected file source when filtering Today across the spring Time Zone change", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-09T02:00:00Z"));
  const requested: URLSearchParams[] = [];
  server.use(
    api.get("/api/files", ({ request }) => {
      requested.push(new URL(request.url).searchParams);
      return list([{ ...example, bizType: "standalone" }]);
    }),
  );
  const { router } = await renderFiles(
    [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ],
    {
      timezone: "America/New_York",
    },
  );
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  const source = agent.snapshot().find((item) => !item.offPage && item.label === "文件来源");
  expect(source).toBeDefined();
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: source!.ref, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  const standalone = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  ).find((item) => item.textContent === "独立上传");
  expect(standalone).toBeDefined();
  await act(async () => standalone!.click());
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ bizType: "standalone" }),
  );
  expect(host.querySelector('input[aria-label="开始日期"]')).not.toBeNull();
  expect(host.querySelector('input[aria-label="结束日期"]')).not.toBeNull();
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="选择日期"]');
  expect(trigger).not.toBeNull();
  await act(async () => trigger!.click());
  const today = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "今天",
  );
  expect(today).toBeDefined();
  await act(async () => today!.click());
  await waitFor(() =>
    expect(Object.fromEntries(requested.at(-1)!)).toMatchObject({
      bizType: "standalone",
      startAt: "2026-03-08T05:00:00.000Z",
      endBefore: "2026-03-09T04:00:00.000Z",
    }),
  );
});

it("shows access denied when the server has already revoked a previously granted file list permission", async () => {
  server.use(
    api.get("/api/files", () =>
      Response.json({ code: "FORBIDDEN", message: "无权访问" }, { status: 403 }),
    ),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST]);
  await waitFor(() => expect(host.textContent).toBe("403"));
});

it("hides cached files and totals until the same search has been authorized again", async () => {
  const next = Promise.withResolvers<Response>();
  server.use(
    api.get("/api/files", () => list(), { once: true }),
    api.get("/api/files", () => next.promise),
  );
  const { router } = await renderFiles(
    [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ],
    { search: "?keyword=HT" },
  );
  await waitFor(() => expect(host.textContent).toContain("HT-2026-0186"));
  expect(host.textContent).toContain("共 1 条");
  await act(async () => {
    await router.navigate({ to: "/examples/attachments" });
  });
  await act(async () => {
    await router.navigate({ to: "/system/files", search: { keyword: "HT" } });
  });
  expect(host.textContent).not.toContain("HT-2026-0186");
  expect(host.textContent).not.toContain(example.originalName);
  expect(host.textContent).not.toContain("共 1 条");
  await act(async () => next.resolve(list([])));
  await waitFor(() => expect(host.textContent).toContain("共 0 条记录"));
});

it("reports a failed query separately from an empty result after retrying", async () => {
  server.use(
    api.get(
      "/api/files",
      () => Response.json({ code: "SERVICE_UNAVAILABLE", message: "临时不可用" }, { status: 503 }),
      { once: true },
    ),
    api.get("/api/files", () => list([])),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST]);
  await waitFor(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("文件列表加载失败"),
  );
  expect(host.textContent).not.toContain("暂无数据");
  expect(host.textContent).not.toContain("共 0 条记录");
  const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button');
  expect(retry?.textContent).toBe("重试");
  await act(async () => retry!.click());
  await waitFor(() => expect(host.textContent).toContain("暂无数据"));
  expect(host.textContent).toContain("共 0 条记录");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

async function press(label: string) {
  await user.click(screen.getByRole("button", { name: label }));
}

it("refreshes the file list when returning immediately after deleting the last linked record", async () => {
  let deleted = false;
  server.use(
    api.get("/api/files", () => list(deleted ? [] : [example])),
    api.delete(recordPath, ({ response }) => {
      deleted = true;
      return response(200).json({ id: 31, recordNo: "HT-2026-0186" });
    }),
    api.get(recordPath, ({ response }) =>
      response(200).json({
        id: 31,
        recordNo: "HT-2026-0186",
        body: [],
        supplements: [
          {
            id: 7,
            originalName: example.originalName,
            sizeBytes: 1536,
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          },
        ],
      }),
    ),
  );
  const { router } = await renderFiles([
    PERMISSIONS.SYSTEM_FILE_LIST,
    PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE,
  ]);
  await waitFor(() => expect(host.querySelector("tbody")?.textContent).toContain("已关联"));
  await act(async () => {
    await router.navigate({ to: "/examples/attachments", search: { recordNo: "HT-2026-0186" } });
  });
  await waitFor(() => expect(host.textContent).toContain("删除"));
  await press("删除");
  await press("确认删除");
  await waitFor(() => expect(host.textContent).not.toContain("HT-2026-0186"));
  await act(async () => {
    await router.navigate({ to: "/system/files" });
  });
  await waitFor(() => expect(host.textContent).toContain("共 0 条记录"));
  expect(host.textContent).not.toContain(example.originalName);
  expect(host.textContent).not.toContain("HT-2026-0186");
});

const details: ApiComponents["schemas"]["FileDetail"] = {
  id: 7,
  bizType: "general_attachment",
  expiresAt: null,
  originalName: example.originalName,
  sizeBytes: 1536,
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  associationStatus: "linked",
  createdAt: example.createdAt,
  uploaderName: example.uploaderName,
  uploaderArchived: false,
  deptName: "供应链部",
  canDownload: false,
  canDelete: false,
  referenceCount: 1,
  references: [
    {
      entityName: "示例单据",
      recordNo: "HT-2026-0186",
      fieldName: "补充材料",
      detailPath: "/examples/attachments",
    },
  ],
};

function dialog() {
  return screen.queryByRole("dialog");
}

it("refreshes the selected file search after standalone upload and keeps the original available without a record", async () => {
  const file = {
    ...example,
    bizType: "standalone",
    originalName: "guide.txt",
    sizeBytes: 5,
    canDownload: true,
    associationStatus: "unlinked",
    reference: null,
  } as const;
  let uploaded = false;
  const queries: URLSearchParams[] = [];
  server.use(
    api.get("/api/files", ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return list(uploaded ? [file] : []);
    }),
    api.post("/api/files/presign-upload", ({ response }) => response(201).json(presignedUpload(7))),
    api.post("/api/files/{id}/confirm", ({ response }) => {
      uploaded = true;
      return response(200).json({
        ...file,
        status: "ready",
        mimeType: "text/plain",
        deptId: 1,
        createdBy: "reader",
      });
    }),
    api.get(filePath, ({ response }) =>
      response(200).json({
        ...details,
        ...file,
        mimeType: "text/plain",
        referenceCount: 0,
        references: [],
      }),
    ),
  );
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (this: XMLHttpRequest) {
    Object.defineProperty(this, "status", { value: 200 });
    this.dispatchEvent(new Event("load"));
  });
  const { router } = await renderFiles(
    [
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ],
    { search: "?keyword=guide&fileType=.txt&associationStatus=unlinked" },
  );
  await waitFor(() => expect(host.textContent).toContain("共 0 条记录"));
  const search = router.state.location.href;
  await press("上传文件");
  const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, {
    target: { files: [new File(["guide"], file.originalName, { type: "text/plain" })] },
  });
  await press("开始上传（1）");
  await waitFor(() => expect(dialog()?.textContent).toContain("已上传"));
  await user.click(screen.getByText("关闭", { selector: "button" }));
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(file.originalName),
  );
  expect(router.state.location.href).toBe(search);
  expect(Object.fromEntries(queries.at(-1)!)).toMatchObject({
    keyword: "guide",
    fileType: ".txt",
    associationStatus: "unlinked",
  });
  await press("详情 guide.txt (#7)");
  await waitFor(() => expect(dialog()?.textContent).toContain("长期保留"));
  expect(dialog()?.textContent).toContain("下载文件");
  expect(dialog()?.textContent).not.toContain("暂存");
});

it("shows a linked standalone file without a record count or link when no reference is readable", async () => {
  const file = { ...example, bizType: "standalone", reference: null, canDownload: true } as const;
  server.use(
    api.get("/api/files", () => list([file])),
    api.get(filePath, ({ response }) =>
      response(200).json({ ...details, ...file, references: [], referenceCount: 0 }),
    ),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  await waitFor(() => expect(host.querySelector("tbody")?.textContent).toContain("已关联"));
  await press("详情 设备报价单.xlsx (#7)");
  await waitFor(() => expect(dialog()?.textContent).toContain("已关联"));
  expect(dialog()?.textContent).toContain("文件来源独立上传");
  expect(dialog()?.textContent).toContain("文件仍在使用，解除所有关联后才能删除");
  expect(dialog()?.textContent).toContain("下载文件");
  expect(dialog()?.textContent).not.toMatch(/关联记录\d|原业务记录|未关联|关联字段/);
  expect(dialog()?.querySelector("a")).toBeNull();
});

it("reauthorizes both the visible list and open Sheet when only Data Scope changes", async () => {
  const permissions = [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ];
  const role = { roleId: 1, roleCode: "reader", customDeptIds: [] };
  let narrowed = false;
  server.use(
    api.get("/api/files", () => list(narrowed ? [] : [example])),
    api.get(filePath, ({ response }) =>
      narrowed
        ? Response.json({ code: "NOT_FOUND", message: "找不到文件" }, { status: 404 })
        : response(200).json(details),
    ),
  );
  const { refresh } = await renderFiles(permissions, {
    dataScopes: [{ ...role, dataScope: "ALL" }],
  });
  await waitFor(() => expect(host.textContent).toContain("HT-2026-0186"));
  await press("详情 设备报价单.xlsx (#7)");
  await waitFor(() => expect(dialog()?.textContent).toContain("HT-2026-0186"));
  narrowed = true;
  refresh({ dataScopes: [{ ...role, dataScope: "SELF" }] });
  await waitFor(() => expect(host.textContent).toContain("共 0 条记录"));
  await waitFor(() => expect(dialog()?.textContent).toContain("找不到文件"));
  expect(document.body.textContent).not.toContain("HT-2026-0186");
  expect(document.body.textContent).not.toContain(example.originalName);
});

it("opens the selected file in a Sheet with the file Department and the User’s local upload time", async () => {
  server.use(
    api.get("/api/files", () => list()),
    api.get(filePath, ({ response }) => response(200).json(details)),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ], {
    timezone: "America/New_York",
  });
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  expect(paths()).toEqual(["/api/files"]);
  const button = agent
    .snapshot()
    .find((item) => !item.offPage && item.label === "详情 设备报价单.xlsx (#7)");
  expect(button).toBeDefined();
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: button!.ref, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  await waitFor(() => expect(dialog()?.textContent).toContain("供应链部"));
  expect(paths()).toEqual(["/api/files", "/api/files/7"]);
  expect(dialog()?.textContent).toMatch(
    /文件详情.*设备报价单\.xlsx.*XLSX.*1\.50 KB.*已关联.*林悦.*供应链部.*2026-12-11 19:33/,
  );
  expect(dialog()?.textContent).not.toContain("下载");
});

it.each(["123", "1e3"])(
  "opens the linked record with its exact string number %s",
  async (recordNo) => {
    server.use(
      api.get("/api/files", () =>
        list([{ ...example, reference: { entityName: "示例单据", recordNo } }]),
      ),
      api.get(filePath, ({ response }) =>
        response(200).json({
          ...details,
          references: [{ ...details.references[0]!, recordNo }],
        }),
      ),
      api.get(recordPath, ({ response }) =>
        response(200).json({
          id: 31,
          recordNo,
          body: [],
          supplements: [
            {
              id: 7,
              originalName: example.originalName,
              sizeBytes: 1536,
              mimeType: details.mimeType,
            },
          ],
        }),
      ),
    );
    await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ]);
    await waitFor(() =>
      expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
    );
    await press("详情 设备报价单.xlsx (#7)");
    await waitFor(() => expect(dialog()?.textContent).toContain("关联记录1"));
    expect(dialog()?.textContent).toContain("补充材料");
    expect(dialog()?.textContent).toContain("原业务记录");
    const link = dialog()?.querySelector("a");
    expect(link?.textContent).toContain(recordNo);
    expect(link?.textContent).toContain("示例单据");
    await act(async () => link!.click());
    await waitFor(() => expect(host.querySelector("h2")?.textContent).toBe(recordNo));
    expect(host.textContent).toContain(example.originalName);
    expect(host.textContent).not.toContain("编辑");
  },
);

it("returns focus to Details after closing and reads the next file without changing the table search", async () => {
  const next = { ...example, id: 8, originalName: "第二份.xlsx" };
  server.use(
    api.get("/api/files", () => list([example, next])),
    api.get(filePath, ({ params, response }) =>
      response(200).json(
        Number(params.id) === 7 ? details : { ...details, id: 8, originalName: next.originalName },
      ),
    ),
  );
  const { router } = await renderFiles(
    [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.EXAMPLE_ATTACHMENT_READ],
    {
      search: "?keyword=HT&fileType=.xlsx&associationStatus=linked&sortOrder=asc",
    },
  );
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(next.originalName),
  );
  const search = router.state.location.href;
  const [first, second] = host.querySelectorAll<HTMLButtonElement>("tbody button");
  first!.focus();
  await act(async () => first!.click());
  await waitFor(() => expect(dialog()?.textContent).toContain(example.originalName));
  await press("关闭");
  await waitFor(() => expect(document.activeElement === first).toBe(true));
  expect(router.state.location.href).toBe(search);
  second!.focus();
  await act(async () => second!.click());
  await waitFor(() => expect(dialog()?.textContent).toContain(next.originalName));
  expect(dialog()?.textContent).not.toContain(example.originalName);
});

it("requests a download only from the authorized Sheet action and restores row focus afterwards", async () => {
  const links = captureDownloads();
  server.use(
    api.get("/api/files", () => list([{ ...example, canDownload: true }])),
    api.get(filePath, ({ response }) => response(200).json({ ...details, canDownload: true })),
    api.get(downloadPath, ({ response }) =>
      response(200).json({
        fileId: 7,
        fileName: example.originalName,
        mimeType: details.mimeType,
        sizeBytes: 1536,
        downloadUrl: "https://storage.example/sheet",
        expiresAt: "2026-12-12T00:38:00.000Z",
        expiresInSeconds: 300,
      } satisfies ApiComponents["schemas"]["FileDownloadUrlResponse"]),
    ),
  );
  await renderFiles([
    PERMISSIONS.SYSTEM_FILE_LIST,
    PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  ]);
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  const button = host.querySelector<HTMLButtonElement>("tbody button")!;
  await user.click(button);
  await waitFor(() => expect(dialog()?.textContent).toContain("下载文件"));
  expect(paths()).toEqual(["/api/files", "/api/files/7"]);
  await press("下载文件");
  expect(paths().at(-1)).toBe("/api/files/7/download-url");
  expect(links.map((item) => item.href)).toEqual(["https://storage.example/sheet"]);
  await press("关闭");
  await waitFor(() => expect(document.activeElement === button).toBe(true));
});

it.each([
  ["zh-CN", "America/New_York", "详情 设备报价单.xlsx (#7)", "业务附件", "2026-12-12 19:33"],
  [
    "en-US",
    "America/Los_Angeles",
    "Details 设备报价单.xlsx (#7)",
    "Business attachment",
    "Dec 12, 2026, 4:33 PM",
  ],
  [
    "ja-JP",
    "Asia/Tokyo",
    "设备报价单.xlsx (#7) を詳細",
    "業務添付ファイル",
    "2026年12月13日 09:33",
  ],
] as const)(
  "displays the temporary attachment deadline in %s and the selected Time Zone",
  async (locale, timezone, label, source, deadline) => {
    const file = {
      ...example,
      associationStatus: "unlinked",
      expiresAt: "2026-12-13T00:33:00.000Z",
      reference: null,
    } as const;
    server.use(
      api.get("/api/files", () => list([file])),
      api.get(filePath, ({ response }) =>
        response(200).json({ ...details, ...file, references: [], referenceCount: 0 }),
      ),
    );
    await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST], { locale, timezone });
    await waitFor(() => expect(host.querySelector("tbody")?.textContent).toContain(source));
    await press(label);
    await waitFor(() => expect(dialog()?.textContent).toContain(example.originalName));
    expect(dialog()?.textContent).toContain(source);
    expect(dialog()?.textContent).toContain(deadline);
  },
);

it("explains an unlinked Business Attachment without a record link or download", async () => {
  const associationStatus = "unlinked";
  const expiresAt = "2026-12-13T00:33:00.000Z";
  server.use(
    api.get("/api/files", () =>
      list([{ ...example, associationStatus, expiresAt, reference: null }]),
    ),
    api.get(filePath, ({ response }) =>
      response(200).json({
        ...details,
        associationStatus,
        expiresAt,
        references: [],
        referenceCount: 0,
      }),
    ),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  await press("详情 设备报价单.xlsx (#7)");
  await waitFor(() => expect(dialog()?.textContent).toContain("尚未关联"));
  expect(dialog()?.textContent).toContain("关联记录0");
  expect(dialog()?.querySelector("a")).toBeNull();
  expect(dialog()?.textContent).not.toContain("下载文件");
  expect(dialog()?.textContent).not.toContain("原业务记录");
});

it.each([
  [403, "FORBIDDEN", "无权查看文件"],
  [404, "NOT_FOUND", "找不到文件"],
  [503, "SERVICE_UNAVAILABLE", "服务暂不可用"],
] as const)(
  "clears prior links and downloads when reauthorization fails with %s",
  async (status, code, message) => {
    const next = Promise.withResolvers<Response>();
    server.use(
      api.get("/api/files", () => list([{ ...example, canDownload: true }])),
      api.get(filePath, ({ response }) => response(200).json({ ...details, canDownload: true }), {
        once: true,
      }),
      api.get(filePath, () => next.promise, { once: true }),
      api.get(filePath, ({ response }) => response(200).json(details)),
    );
    await renderFiles([
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ]);
    await waitFor(() =>
      expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
    );
    await press("详情 设备报价单.xlsx (#7)");
    await waitFor(() => expect(dialog()?.textContent).toContain("下载文件"));
    await press("关闭");
    await press("详情 设备报价单.xlsx (#7)");
    expect(dialog()?.textContent).not.toContain("HT-2026-0186");
    expect(dialog()?.textContent).not.toContain("下载文件");
    next.resolve(Response.json({ code, message }, { status }));
    await waitFor(() =>
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(message),
    );
    expect(dialog()?.querySelector("a")).toBeNull();
    expect(dialog()?.textContent).not.toContain("下载文件");
    await press("重试");
    await waitFor(() => expect(dialog()?.textContent).toContain("HT-2026-0186"));
    expect(dialog()?.textContent).not.toContain("下载文件");
  },
);

it("keeps other row downloads disabled while a Sheet download is pending, without losing the original focus", async () => {
  const pending = Promise.withResolvers<Response>();
  server.use(
    api.get("/api/files", () =>
      list([
        { ...example, canDownload: true },
        { ...example, id: 8, originalName: "第二份.xlsx", canDownload: true },
      ]),
    ),
    api.get(filePath, ({ response }) => response(200).json({ ...details, canDownload: true })),
    api.get(downloadPath, () => pending.promise),
  );
  await renderFiles([
    PERMISSIONS.SYSTEM_FILE_LIST,
    PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  ]);
  await waitFor(() =>
    expect(host.querySelector("tbody")?.textContent).toContain(example.originalName),
  );
  const button = host.querySelector<HTMLButtonElement>("tbody button")!;
  await user.click(button);
  await waitFor(() => expect(dialog()?.textContent).toContain("下载文件"));
  await press("下载文件");
  await press("关闭");
  const other = () =>
    host.querySelector<HTMLButtonElement>("tbody tr:last-child button:last-child");
  await waitFor(() => expect(other()?.disabled).toBe(true));
  pending.resolve(Response.json({ code: "FORBIDDEN", message: "无权下载" }, { status: 403 }));
  await waitFor(() => expect(other()?.disabled).toBe(false));
  expect(document.activeElement === button).toBe(true);
});

const standalone = {
  ...example,
  bizType: "standalone",
  associationStatus: "unlinked",
  reference: null,
  canDelete: true,
} as const;

it("lets an agent choose the second of two identically named Files by its row action", async () => {
  server.use(
    api.get("/api/files", () => list([standalone, { ...standalone, id: 8 }])),
    api.get(filePath, ({ response }) => response(200).json({ ...details, ...standalone, id: 8 })),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DELETE]);
  await screen.findAllByText(standalone.originalName);
  const labels = agent
    .snapshot()
    .filter((item) => !item.offPage)
    .map((item) => item.label);
  for (const label of [
    "详情 设备报价单.xlsx (#7)",
    "详情 设备报价单.xlsx (#8)",
    "设备报价单.xlsx (#7) 的操作",
    "设备报价单.xlsx (#8) 的操作",
  ]) {
    expect(
      labels.filter((value) => value === label),
      label,
    ).toHaveLength(1);
  }
  await act(async () => {
    const result = await agent.act({
      steps: [{ ref: "详情 设备报价单.xlsx (#8)", action: "press" }],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  await waitFor(() => expect(paths()).toEqual(["/api/files", "/api/files/8"]));
});

it("keeps deletion in the row menu without download Permission and retires only the confirmed file", async () => {
  const pending = Promise.withResolvers<Response>();
  const requests: Request[] = [];
  let retired = false;
  server.use(
    api.delete(filePath, async ({ request }) => {
      requests.push(request);
      const response = await pending.promise;
      retired = true;
      return response;
    }),
    api.get("/api/files", () =>
      list([
        { ...example, id: 8, originalName: "附件.xlsx" },
        {
          ...standalone,
          id: 9,
          originalName: "使用中.xlsx",
          associationStatus: "linked",
          canDelete: false,
        },
        ...(retired ? [] : [standalone]),
      ]),
    ),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DELETE]);
  const more = () => host.querySelectorAll<HTMLButtonElement>('tbody button[aria-haspopup="menu"]');
  await waitFor(() => expect(more()).toHaveLength(1));
  const trigger = more()[0]!;
  expect(trigger.closest("tr")?.textContent).toContain(standalone.originalName);
  expect(host.querySelector("tbody")?.textContent).not.toContain("删除");
  const open = async () => {
    trigger.focus();
    await act(async () => trigger.click());
    expect(document.querySelector('[role="menuitem"]')?.textContent).toBe("删除");
    const menu = agent
      .snapshot()
      .find((entry) => entry.component === "menu" && entry.label === "设备报价单.xlsx (#7) 的操作");
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: menu!.ref, action: "press", args: ["删除"] }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    await waitFor(() =>
      expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
        standalone.originalName,
      ),
    );
  };
  await open();
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("无法撤销");
  await press("取消");
  await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
  expect(requests).toHaveLength(0);
  await open();
  await press("确认删除");
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(new URL(requests[0]!.url).pathname).toBe("/api/files/7");
  expect(requests[0]!.headers.has("Idempotency-Key")).toBe(true);
  const buttons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
  );
  expect(buttons).toHaveLength(2);
  expect(buttons.every((button) => button.disabled)).toBe(true);
  pending.resolve(Response.json({ id: 7 }, { status: 202 }));
  await waitFor(() => expect(host.textContent).toContain("共 2 条"));
  expect(host.querySelector("tbody")?.textContent).not.toContain(standalone.originalName);
  expect(host.querySelector("tbody")?.textContent).toContain("使用中.xlsx");
  await screen.findByText("文件已删除");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(more()).toHaveLength(0);
  expect(requests).toHaveLength(1);
});

it("does not offer deletion when the current User lacks the delete Permission", async () => {
  server.use(api.get("/api/files", () => list([{ ...standalone, canDownload: true }])));
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  await waitFor(() => expect(host.querySelector("tbody")?.textContent).toContain("下载"));
  expect(host.querySelector('tbody button[aria-haspopup="menu"]')).toBeNull();
  expect(host.querySelector("tbody")?.textContent).not.toContain("删除");
});

it("requires a person's approval before an agent can confirm deletion of the named original", async () => {
  const deletions: string[] = [];
  server.use(
    api.get("/api/files", () => list(deletions.length ? [] : [standalone])),
    api.delete(filePath, ({ request, response }) => {
      deletions.push(new URL(request.url).pathname);
      return response(202).json({ id: standalone.id });
    }),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DELETE]);
  const menu = () => host.querySelector<HTMLButtonElement>('tbody button[aria-haspopup="menu"]');
  await waitFor(() => expect(menu()).toBeTruthy());
  await act(async () => menu()!.click());
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.click());
  await waitFor(() =>
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      standalone.originalName,
    ),
  );
  const confirm = async (allowed: boolean) => {
    approveDeletion = allowed;
    await act(async () => {
      const result = await agent.act({ steps: [{ ref: "确认删除", action: "press" }] });
      expect(result.ok, result.error?.message).toBe(allowed);
    });
  };
  await confirm(false);
  expect(deletions).toEqual([]);
  const action = agent.snapshot().find((entry) => !entry.offPage && entry.label === "确认删除");
  expect(action?.confirm).toContain(standalone.originalName);
  expect(action?.confirm).toContain("无法撤销");
  await confirm(true);
  await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
  expect(deletions).toEqual(["/api/files/7"]);
});

it("opens a preview only on demand and requests a new URL after an error, without a download", async () => {
  const file = { ...example, originalName: "note.txt", mimeType: "text/plain", canDownload: true };
  server.use(
    api.get("/api/files", () => list([file])),
    api.get(
      "/api/files/{id}/preview-url",
      () =>
        Response.json(
          {
            code: "FORBIDDEN",
            message: "无权限",
            details: [{ message: "当前账号无法读取这个文件" }],
          },
          { status: 403 },
        ),
      {
        once: true,
      },
    ),
    api.get("/api/files/{id}/preview-url", ({ response }) =>
      response(200).json({ previewUrl: "https://storage.example/7" }),
    ),
    api.untyped.get(
      "https://storage.example/7",
      () =>
        new Response("preview content", {
          headers: { "Access-Control-Allow-Origin": location.origin },
        }),
    ),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  const open = await screen.findByRole("button", { name: "预览 note.txt (#7)" });
  expect(paths()).toEqual(["/api/files"]);
  await user.click(open);
  await screen.findByText("当前账号无法读取这个文件");
  await user.click(await screen.findByRole("button", { name: "重试" }));
  await screen.findByText("preview content");
  expect(calls.filter((r) => r.method === "GET").map((r) => new URL(r.url).pathname)).toEqual([
    "/api/files",
    "/api/files/7/preview-url",
    "/api/files/7/preview-url",
    "/7",
  ]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("preview content")).toBeNull());
});

it("does not request image bytes when file details are readable but download is unavailable", async () => {
  const image = { ...example, originalName: "photo.png", mimeType: "image/png" };
  server.use(
    api.get("/api/files", () => list([image])),
    api.get(filePath, () => Response.json({ ...details, ...image })),
  );
  await renderFiles([PERMISSIONS.SYSTEM_FILE_LIST]);
  await user.click(await screen.findByRole("button", { name: "详情 photo.png (#7)" }));
  await waitFor(() => expect(dialog()?.textContent).toContain("供应链部"));
  expect(screen.queryByRole("button", { name: /^预览 photo\.png/ })).toBeNull();
  expect(paths()).toEqual(["/api/files", "/api/files/7"]);
});

it("ignores late responses from a different file with the same name and closes when access changes", async () => {
  const file = { ...example, originalName: "same.txt", mimeType: "text/plain", canDownload: true };
  const first = Promise.withResolvers<Response>();
  const storage = (body: string) =>
    new Response(body, { headers: { "Access-Control-Allow-Origin": location.origin } });
  server.use(
    api.get("/api/files", () => list([file, { ...file, id: 8 }])),
    api.get("/api/files/{id}/preview-url", ({ params, response }) =>
      response(200).json({ previewUrl: "https://storage.example/" + params.id }),
    ),
    api.untyped.get("https://storage.example/7", () => first.promise),
    api.untyped.get("https://storage.example/8", () => storage("selected file")),
  );
  const { refresh } = await renderFiles([
    PERMISSIONS.SYSTEM_FILE_LIST,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  ]);
  await screen.findAllByText("same.txt");
  const previews = agent
    .snapshot()
    .filter((item) => !item.offPage && item.label?.startsWith("预览 "));
  expect(previews).toHaveLength(2);
  expect(previews.map((item) => item.label)).toEqual(
    expect.arrayContaining(["预览 same.txt (#7)", "预览 same.txt (#8)"]),
  );
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: "预览 same.txt (#7)", action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  await waitFor(() => expect(paths()).toContain("/7"));
  await press("下一个文件");
  await screen.findByText("selected file");
  await act(async () => first.resolve(storage("stale file")));
  expect(screen.queryByText("stale file")).toBeNull();
  expect(screen.getByText("selected file")).toBeTruthy();
  refresh({ permissions: [PERMISSIONS.SYSTEM_FILE_LIST] });
  await waitFor(() => expect(screen.queryByText("selected file")).toBeNull());
  expect(screen.queryAllByRole("button", { name: /^预览 same\.txt/ })).toHaveLength(0);
});
