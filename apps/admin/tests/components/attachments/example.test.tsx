// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createAgent } from "@ui-sdk/react/agent";
import { PERMISSIONS } from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { Toaster } from "@workspace/ui/components/toast";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { act, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AttachmentExample } from "@/components/attachment-example";
import { AttachmentList } from "@/components/attachment-list";
import { loadAdminMessages } from "@/i18n/messages";
import { AuthzProvider, type AuthzMe } from "@/lib/authz";

import { captureDownloads } from "../../support/downloads";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

// 静态客户端在模块初始化时读取 fetch，查询和表单提交共用同一个 HTTP 边界。
const fetchRequest = vi.hoisted(() => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
});

const agent = createAgent();
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

beforeEach(() => {
  // Without the browser top layer, happy-dom moves every dialog to body and hides nested form bugs.
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
  vi.stubGlobal("fetch", fetchRequest.mockReset());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  return bindTestRegionalPreferences();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(
  permissions: AuthzMe["permissions"],
  children: ReactNode,
  locale: Locale = "zh-CN",
) {
  const messages = await loadAdminMessages(locale);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthzProvider
          initialAuthz={{
            userId: "reader",
            deptId: 1,
            deptName: "営業部",
            deptPath: "1",
            roleCodes: [],
            permissions,
            dataScopes: [],
            isSuperAdmin: false,
          }}
        >
          <UiLocaleProvider locale={locale}>
            <IntlProvider locale={locale} messages={messages}>
              {children}
              <Toaster />
            </IntlProvider>
          </UiLocaleProvider>
        </AuthzProvider>
      </QueryClientProvider>,
    ),
  );
}

async function renderList(permissions: AuthzMe["permissions"]) {
  const requestDownload = vi.fn(async () => ({
    data: { downloadUrl: "https://storage.example/order" },
  }));
  await render(
    permissions,
    <AttachmentList
      label="補足資料"
      files={[
        {
          id: 8,
          originalName: "見積.改訂.XlsX",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          sizeBytes: 1536,
        },
        { id: 2, originalName: "発注書.PDF", mimeType: "application/pdf", sizeBytes: 573 },
      ]}
      requestDownload={requestDownload}
    />,
    "ja-JP",
  );
  return requestDownload;
}

function Example({ initial }: { initial?: string }) {
  const [recordNo, setRecordNo] = useState(initial);
  return <AttachmentExample recordNo={recordNo} onOpen={setRecordNo} />;
}

async function waitForView(assertion: () => void) {
  await vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 16));
      });
      assertion();
    },
    { interval: 0 },
  );
}

async function press(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.textContent === label,
  );
  expect(button, document.body.textContent).toBeDefined();
  await act(async () => button!.click());
}

function fileTrigger(label: string, action = "从文件管理选择") {
  const group = attachmentGroup(label);
  const trigger = Array.from(group.querySelectorAll("button")).find(
    (button) => button.textContent === action,
  );
  expect(trigger, label).toBeDefined();
  return trigger!;
}

function attachmentGroup(label: string) {
  const group = Array.from(document.querySelectorAll('[role="group"][aria-labelledby]')).find(
    (element) =>
      document.getElementById(element.getAttribute("aria-labelledby")!)?.textContent === label,
  );
  expect(group, label).toBeDefined();
  return group!;
}

async function typeNumber(scope: ParentNode, value: string) {
  const input = scope.querySelector<HTMLInputElement>('input[name="recordNo"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function selectFile(fileName = "quote.txt") {
  const input = attachmentGroup("补充材料").querySelector<HTMLInputElement>("input[type=file]")!;
  const files = new DataTransfer();
  files.items.add(new File(["quote"], fileName, { type: "text/plain" }));
  await act(async () => {
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("shows saved files in field order with format and size but no actions for a reader without download permission", async () => {
  const requestDownload = await renderList([]);
  expect(host.textContent).toContain("補足資料");
  expect(host.textContent).toMatch(/見積\.改訂\.XlsX.*XLSX.*1\.50 KB.*発注書\.PDF.*PDF.*573 B/s);
  expect(host.querySelector("button")).toBeNull();
  expect(requestDownload).not.toHaveBeenCalled();
});

it("requests the selected file only when the reader clicks download", async () => {
  const links = captureDownloads();
  const requestDownload = await renderList([PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  expect(requestDownload).not.toHaveBeenCalled();
  const button = agent
    .snapshot()
    .find((item) => !item.offPage && item.label?.includes("発注書.PDF"));
  expect(button).toBeDefined();
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: button!.ref, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(requestDownload).toHaveBeenCalledExactlyOnceWith(2);
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/order"]);
});

it("opens the record by number without file management permission and downloads through its own field", async () => {
  const requests: string[] = [];
  const links = captureDownloads();
  fetchRequest.mockImplementation(async (request) => {
    const path = new URL((request as Request).url).pathname;
    requests.push(path);
    if (path === "/api/attachment-examples/HT-17") {
      return Response.json({
        id: 4,
        recordNo: "HT-17",
        body: [{ id: 44, originalName: "main.pdf", mimeType: "application/pdf", sizeBytes: 123 }],
        supplements: [
          { id: 32, originalName: "offer.txt", mimeType: "text/plain", sizeBytes: 203 },
        ],
      });
    }
    return Response.json({ downloadUrl: "https://storage.example/offer" });
  });
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
    <Example initial="HT-17" />,
    "en-US",
  );
  await waitForView(() => expect(host.textContent).toContain("offer.txt"));
  expect(host.textContent).toContain("HT-17");
  expect(host.textContent).toMatch(/Main document.*main.pdf.*Supporting documents.*offer.txt/);
  expect(host.textContent).not.toContain("New record");
  expect(requests).toEqual(["/api/attachment-examples/HT-17"]);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label*="offer.txt"]')!.click(),
  );
  expect(requests.at(-1)).toBe("/api/attachment-examples/HT-17/supplements/32/download-url");
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/offer"]);
});

it("validates a record number before lookup and shows an empty field for a record without attachments", async () => {
  fetchRequest.mockResolvedValueOnce(
    Response.json({ id: 7, recordNo: "HT-18", body: [], supplements: [] }),
  );
  await render([PERMISSIONS.EXAMPLE_ATTACHMENT_READ], <Example />);
  await press("打开记录");
  expect(host.querySelector('input[aria-invalid="true"]')).not.toBeNull();
  expect(fetchRequest).not.toHaveBeenCalled();
  await typeNumber(host, " HT-18 ");
  await press("打开记录");
  await waitForView(() => expect(host.textContent).toContain("暂无附件"));
  expect(host.textContent).toContain("HT-18");
  expect(host.textContent).not.toContain("新建记录");
  expect(new URL((fetchRequest.mock.calls[0]![0] as Request).url).pathname).toBe(
    "/api/attachment-examples/HT-18",
  );
});

it("clears previously visible files when a fresh lookup of the same number loses access", async () => {
  fetchRequest
    .mockResolvedValueOnce(
      Response.json({
        id: 15,
        recordNo: "HT-15",
        body: [],
        supplements: [
          { id: 31, originalName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 960 },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ code: "NOT_FOUND", message: "找不到记录" }, { status: 404 }),
    );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
    <Example initial="HT-15" />,
  );
  await waitForView(() => expect(host.textContent).toContain("plan.pdf"));
  await typeNumber(host, "HT-15");
  await press("打开记录");
  await waitForView(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("找不到记录"),
  );
  expect(host.textContent).not.toContain("plan.pdf");
  expect(host.textContent).not.toContain("下载");
});

it("does not read a record after a create-only User saves it without upload permission", async () => {
  fetchRequest.mockResolvedValueOnce(Response.json({ id: 17, recordNo: "B-01" }, { status: 201 }));
  const onOpen = vi.fn();
  await render([PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE], <AttachmentExample onOpen={onOpen} />);
  expect(host.textContent).not.toContain("打开记录");
  await press("新建记录");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('input[type="file"]')).toBeNull();
  expect(dialog.textContent).toContain("您没有上传文件的权限。");
  expect(dialog.textContent).not.toContain("从文件管理选择");
  await press("保存");
  expect(dialog.querySelector('input[aria-invalid="true"]')).not.toBeNull();
  expect(fetchRequest).not.toHaveBeenCalled();
  await typeNumber(dialog, "B-01");
  await press("保存");
  await waitForView(() => expect(document.body.textContent).toContain("记录已保存"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
  expect(fetchRequest).toHaveBeenCalledOnce();
  const request = fetchRequest.mock.calls[0]![0] as Request;
  expect(request.method).toBe("POST");
  await expect(request.json()).resolves.toEqual({ recordNo: "B-01", body: [], supplements: [] });
});

it("discards the draft without uploading or creating a record on cancel", async () => {
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE, PERMISSIONS.SYSTEM_FILE_UPLOAD],
    <Example />,
  );
  await press("新建记录");
  await typeNumber(document.querySelector('[role="dialog"]')!, "HT-20");
  await selectFile();
  expect(document.body.textContent).toContain("quote.txt");
  await press("取消");
  await press("新建记录");
  expect(
    document.querySelector<HTMLInputElement>('[role="dialog"] input[name="recordNo"]')!.value,
  ).toBe("");
  expect(document.body.textContent).not.toContain("quote.txt");
  expect(fetchRequest).not.toHaveBeenCalled();
});

it("labels each attachment field and links a failed upload to its field error on blur", async () => {
  fetchRequest.mockImplementation(async () =>
    Response.json({ code: "BAD_REQUEST", message: "无法上传报价" }, { status: 400 }),
  );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE, PERMISSIONS.SYSTEM_FILE_UPLOAD],
    <Example />,
  );
  await press("新建记录");
  const dialog = document.querySelector('[role="dialog"]')!;
  await typeNumber(dialog, "HT-VALIDATE");
  await selectFile();
  await press("开始上传（1）");
  await waitForView(() => expect(dialog.textContent).toContain("无法上传报价"));
  const [body, supplements] = dialog.querySelectorAll<HTMLElement>(
    '[role="group"][aria-labelledby]',
  );
  expect(body).toBeDefined();
  expect(supplements).toBeDefined();
  expect(document.getElementById(body!.getAttribute("aria-labelledby")!)?.textContent).toContain(
    "正文",
  );
  expect(
    document.getElementById(supplements!.getAttribute("aria-labelledby")!)?.textContent,
  ).toContain("补充材料");
  const retry = supplements!.querySelector<HTMLButtonElement>('button[aria-label*="重试"]')!;
  await act(async () => {
    retry.focus();
    dialog.querySelector<HTMLInputElement>('[name="recordNo"]')!.focus();
  });
  await waitForView(() => expect(supplements!.getAttribute("aria-invalid")).toBe("true"));
  expect(
    document.getElementById(supplements!.getAttribute("aria-describedby")!)?.textContent,
  ).toContain("重试");
  expect(body!.getAttribute("aria-invalid")).toBeNull();
  await press("移除");
  await waitForView(() => expect(supplements!.getAttribute("aria-invalid")).toBeNull());
  expect(supplements!.getAttribute("aria-describedby")).toBeNull();
});

it("keeps the confirmed file after a duplicate record number and opens the corrected record after save", async () => {
  const saved: unknown[] = [];
  const uploaded: Parameters<typeof fetch>[0][] = [];
  fetchRequest.mockImplementation(async (input, init) => {
    if (init?.method === "PUT") {
      uploaded.push(input);
      return new Response();
    }
    const request = input as Request;
    const path = new URL(request.url).pathname;
    switch (path) {
      case "/api/files/presign-upload":
        return Response.json({ fileId: 47, uploadUrl: "https://storage.example/47", headers: {} });
      case "/api/files/47/confirm":
        return Response.json({
          id: 47,
          originalName: "quote.txt",
          sizeBytes: 5,
          mimeType: "text/plain",
          status: "ready",
        });
      case "/api/attachment-examples":
        saved.push(await request.json());
        if (saved.length === 1) {
          return Response.json({ code: "CONFLICT", message: "单号已存在" }, { status: 409 });
        }
        return Response.json({ id: 9, recordNo: "HT-19" }, { status: 201 });
      case "/api/attachment-examples/HT-19":
        return Response.json({
          id: 9,
          recordNo: "HT-19",
          body: [],
          supplements: [
            { id: 47, originalName: "quote.txt", sizeBytes: 5, mimeType: "text/plain" },
          ],
        });
      default:
        throw new Error(path);
    }
  });
  await render(
    [
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
    ],
    <Example />,
  );
  await press("新建记录");
  const dialog = document.querySelector('[role="dialog"]')!;
  await typeNumber(dialog, "HT-18");
  await selectFile();
  await press("保存");
  await waitForView(() => {
    expect(saved).toEqual([{ recordNo: "HT-18", body: [], supplements: [47] }]);
    expect(dialog.textContent).toContain("已上传");
    expect(document.body.textContent).toContain("单号已存在");
    expect(dialog.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false);
  });
  await typeNumber(dialog, "HT-19");
  await press("保存");
  await waitForView(() => expect(host.textContent).toContain("HT-19"));
  expect(uploaded).toEqual(["https://storage.example/47"]);
  expect(saved.at(1)).toEqual({ recordNo: "HT-19", body: [], supplements: [47] });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).toContain("quote.txt");
  expect(host.textContent).toContain("5 B");
});

it("reopens the latest record after cancel so removing an original file retains a concurrent addition", async () => {
  const original = { id: 21, originalName: "original.txt", sizeBytes: 4, mimeType: "text/plain" };
  const added = { ...original, id: 22, originalName: "added.txt" };
  let supplements = [original];
  const updates: unknown[] = [];
  fetchRequest.mockImplementation(async (input) => {
    const request = input as Request;
    if (request.method === "PATCH") {
      updates.push(await request.json());
      supplements = [added];
      return Response.json({ id: 17, recordNo: "HT-EDIT" });
    }
    return Response.json({ id: 17, recordNo: "HT-EDIT", body: [], supplements });
  });
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE],
    <Example initial="HT-EDIT" />,
  );
  const dialog = () => document.querySelector('[role="dialog"]');
  await waitForView(() => expect(host.textContent).toContain("original.txt"));
  await press("编辑");
  await waitForView(() => expect(dialog()?.textContent).toContain("original.txt"));
  await press("取消");
  supplements = [original, added];
  await press("编辑");
  await waitForView(() => expect(dialog()?.textContent).toContain("added.txt"));
  await act(async () =>
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="移除 original.txt"]')!.click(),
  );
  await press("保存修改");
  await waitForView(() => expect(updates).toEqual([{ supplements: [22] }]));
  await waitForView(() => expect(dialog()).toBeNull());
  expect(host.textContent).toContain("added.txt");
});

it("keeps stale attachments out of the editor while access is rechecked and after it is denied", async () => {
  const next = Promise.withResolvers<Response>();
  fetchRequest
    .mockResolvedValueOnce(
      Response.json({
        id: 17,
        recordNo: "HT-EDIT",
        body: [{ id: 21, originalName: "main.txt", sizeBytes: 4, mimeType: "text/plain" }],
        supplements: [],
      }),
    )
    .mockReturnValueOnce(next.promise);
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE],
    <Example initial="HT-EDIT" />,
  );
  await waitForView(() => expect(host.textContent).toContain("main.txt"));
  await press("编辑");
  await waitForView(() => expect(document.body.textContent).not.toContain("main.txt"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  next.resolve(Response.json({ code: "FORBIDDEN", message: "无权查看记录" }, { status: 403 }));
  await waitForView(() => expect(host.textContent).toContain("无权查看记录"));
  expect(document.body.textContent).not.toContain("main.txt");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("cancels an edit without a write and submits only the cleared field again after a failed save", async () => {
  const requests: unknown[] = [];
  const original = { id: 21, originalName: "main.txt", sizeBytes: 4, mimeType: "text/plain" };
  fetchRequest.mockImplementation(async (input) => {
    const request = input as Request;
    if (request.method === "PATCH") {
      requests.push(await request.json());
      if (requests.length === 1)
        return Response.json({ code: "BAD_REQUEST", message: "保存失败" }, { status: 400 });
      return Response.json({ id: 17, recordNo: "HT-EDIT" });
    }
    return Response.json({
      id: 17,
      recordNo: "HT-EDIT",
      body: requests.length === 2 ? [] : [original],
      supplements: [{ ...original, id: 22, originalName: "other.txt" }],
    });
  });
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE],
    <Example initial="HT-EDIT" />,
  );
  await waitForView(() => expect(host.textContent).toContain("main.txt"));
  expect(host.textContent).not.toContain("删除");
  const remove = async () =>
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="移除 main.txt"]')!.click(),
    );
  await press("编辑");
  await remove();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("0 / 1");
  await press("取消");
  expect(requests).toEqual([]);
  await press("编辑");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("1 / 1");
  await remove();
  await press("保存修改");
  await waitForView(() => expect(document.body.textContent).toContain("保存失败"));
  expect(host.textContent).toContain("main.txt");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("待移除");
  await press("保存修改");
  await waitForView(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(requests).toEqual([{ body: [] }, { body: [] }]);
  expect(host.textContent).not.toContain("main.txt");
  expect(host.textContent).toContain("other.txt");
});

it("requires confirmation before deleting and closes the selected record on success", async () => {
  const requests: string[] = [];
  fetchRequest.mockImplementation(async (input) => {
    const request = input as Request;
    requests.push(request.method + " " + new URL(request.url).pathname);
    return Response.json({ id: 31, recordNo: "HT-DELETE", body: [], supplements: [] });
  });
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE],
    <Example initial="HT-DELETE" />,
  );
  await waitForView(() => expect(host.textContent).toContain("HT-DELETE"));
  expect(host.textContent).not.toContain("编辑");
  await press("删除");
  await press("取消");
  expect(requests).toEqual(["GET /api/attachment-examples/HT-DELETE"]);
  await press("删除");
  await press("确认删除");
  await waitForView(() => expect(host.textContent).not.toContain("HT-DELETE"));
  expect(requests).toEqual([
    "GET /api/attachment-examples/HT-DELETE",
    "DELETE /api/attachment-examples/HT-DELETE",
  ]);
  expect(host.textContent).toContain("打开记录");
});

it.each([
  ["en-US", "Edit", "Remove", "Pending removal", "Undo", "Saved"],
  ["ja-JP", "編集", "削除", "削除予定", "元に戻す", "保存済み"],
] as const)(
  "shows removal and undo in the current Locale (%s)",
  async (locale, edit, remove, pending, undo, saved) => {
    fetchRequest.mockImplementation(async () =>
      Response.json({
        id: 41,
        recordNo: "HT-I18N",
        body: [{ id: 9, originalName: "document.txt", sizeBytes: 52, mimeType: "text/plain" }],
        supplements: [],
      }),
    );
    await render(
      [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE],
      <Example initial="HT-I18N" />,
      locale,
    );
    await waitForView(() => expect(host.textContent).toContain("document.txt"));
    await press(edit);
    const dialog = document.querySelector('[role="dialog"]')!;
    await press(remove);
    expect(dialog.textContent).toContain(pending);
    await press(undo);
    expect(dialog.textContent).toContain(saved);
    expect(dialog.textContent).not.toContain(pending);
  },
);

it("selects a standalone main document without upload Permission and discards unconfirmed choices", async () => {
  const writes: unknown[] = [];
  const searches: URL[] = [];
  fetchRequest.mockImplementation(async (input) => {
    const request = input as Request;
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/api/attachment-examples") {
      writes.push(await request.json());
      return Response.json({ id: 15, recordNo: "HT-PICK" }, { status: 201 });
    }
    searches.push(url);
    return Response.json({
      total: 1,
      page: 1,
      pageSize: 10,
      items: [
        {
          id: 66,
          originalName: "手册.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          uploaderName: "李明",
          createdAt: "2026-12-10T10:00:00.000Z",
        },
      ],
    });
  });
  await render(
    [
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
    ],
    <Example />,
  );
  await press("新建记录");
  const form = document.querySelector('[role="dialog"]')!;
  await typeNumber(form, "HT-PICK");
  expect(form.querySelector('input[type="file"]')).toBeNull();
  expect(form.textContent).not.toContain("您没有上传文件的权限。");
  const trigger = fileTrigger("正文");
  async function open() {
    await act(async () => trigger.click());
    await waitForView(() => expect(pickerDialog()?.textContent).toContain("手册.pdf"));
    expect(pickerDialog()?.textContent).toMatch(/PDF.*1.00 KB.*李明/);
    expect(pickerDialog()?.textContent).toContain("5.00 MB");
    const searchInput = pickerDialog()?.querySelector<HTMLInputElement>(
      'input[placeholder="搜索文件名"]',
    );
    expect(searchInput?.form).toBeNull();
    expect(pickerDialog()?.querySelector('[role="radio"]')?.getAttribute("aria-checked")).toBe(
      "false",
    );
  }
  const check = async () =>
    act(async () => pickerDialog()!.querySelector<HTMLElement>('[role="radio"]')!.click());
  await open();
  await check();
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  await waitForView(() => expect(pickerDialog()).toBeUndefined());
  expect(document.activeElement).toBe(trigger);
  expect(form.textContent).not.toContain("手册.pdf");
  await open();
  await check();
  const cancel = Array.from(pickerDialog()!.querySelectorAll("button")).find(
    (button) => button.textContent === "取消",
  );
  await act(async () => cancel!.click());
  await waitForView(() => expect(document.activeElement).toBe(trigger));
  expect(form.textContent).not.toContain("手册.pdf");
  await open();
  const search = agent.snapshot().find((entry) => !entry.offPage && entry.label === "搜索文件名");
  expect(search).toBeDefined();
  // Let React commit the controlled search input before the agent reads it back.
  let change!: ReturnType<typeof agent.act>;
  await act(async () => {
    change = agent.act({ steps: [{ ref: search!.ref, action: "setValue", args: ["手册"] }] });
  });
  const result = await change;
  expect(result.ok, result.error?.message).toBe(true);
  await waitForView(() => expect(searches.at(-1)?.searchParams.get("keyword")).toBe("手册"));
  await waitForView(() => expect(pickerDialog()?.textContent).toContain("手册.pdf"));
  await check();
  await press("确认选择");
  await waitForView(() => expect(pickerDialog()).toBeUndefined());
  expect(document.activeElement).toBe(trigger);
  expect(form.textContent).toContain("手册.pdf");
  expect(writes).toEqual([]);
  await press("保存");
  await waitForView(() =>
    expect(writes).toEqual([{ recordNo: "HT-PICK", body: [66], supplements: [] }]),
  );
  for (const url of searches) {
    expect(url.pathname).toBe("/api/attachment-examples/body/candidates");
    expect(url.searchParams.has("recordNo")).toBe(false);
  }
});

function csvCandidate(id: number, originalName = "报价.csv") {
  return {
    id,
    originalName,
    mimeType: "text/csv",
    sizeBytes: 100 + id,
    uploaderName: `User ${id}`,
    createdAt: "2026-12-11T00:00:00.000Z",
  };
}

const pickerDialog = () => document.querySelectorAll('[role="dialog"]')[1];

function candidateCheckbox(name: string) {
  const row = Array.from(pickerDialog()!.querySelectorAll("tr")).find((item) =>
    Array.from(item.cells).some((cell) => cell.textContent === name),
  );
  const checkbox = row?.querySelector<HTMLButtonElement>('[role="checkbox"]');
  expect(checkbox, name).toBeTruthy();
  return checkbox!;
}

it.each([
  ["zh-CN", "新建记录", "补充材料", "从文件管理选择", "还可选择 4 个文件", "取消"],
  [
    "en-US",
    "New record",
    "Supporting documents",
    "Choose from file management",
    "4 files remaining",
    "Cancel",
  ],
  [
    "ja-JP",
    "伝票を作成",
    "補足資料",
    "ファイル管理から選択",
    "あと 4 件選択できます",
    "キャンセル",
  ],
] as const)(
  "discards a supporting document selection and restores focus in %s",
  async (locale, create, label, choose, remaining, cancel) => {
    fetchRequest.mockImplementation(async () =>
      Response.json({ page: 1, pageSize: 10, total: 1, items: [csvCandidate(1)] }),
    );
    await render(
      [
        PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
        PERMISSIONS.SYSTEM_FILE_LIST,
        PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      ],
      <Example />,
      locale,
    );
    await press(create);
    const trigger = fileTrigger(label, choose);
    for (const dismiss of ["Escape", "cancel"]) {
      await act(async () => trigger.click());
      await waitForView(() => expect(pickerDialog()?.textContent).toContain("报价.csv"));
      const dialog = pickerDialog()!;
      expect(dialog.textContent).toContain(".csv");
      expect(dialog.textContent).toContain("10.00 MB");
      expect(dialog.querySelector<HTMLInputElement>("input[placeholder]")?.form).toBeNull();
      const first = candidateCheckbox("User 1");
      expect(first.getAttribute("aria-checked")).toBe("false");
      await act(async () => {
        first.focus();
        first.click();
      });
      expect(first.getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement === candidateCheckbox("User 1")).toBe(true);
      expect(dialog.textContent).toContain(remaining);
      await act(async () => {
        if (dismiss === "Escape") {
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          );
        } else {
          Array.from(dialog.querySelectorAll("button"))
            .find((button) => button.textContent === cancel)!
            .click();
        }
      });
      await waitForView(() => expect(document.activeElement).toBe(trigger));
      expect(document.body.textContent).not.toContain("报价.csv");
    }
    for (const [request] of fetchRequest.mock.calls) {
      expect(new URL((request as Request).url).pathname).toBe(
        "/api/attachment-examples/supplements/candidates",
      );
    }
  },
);

it("keeps same-name selections across pages, keyword and type without duplicates or uploads", async () => {
  const writes: unknown[] = [];
  const queries: URLSearchParams[] = [];
  const candidates = Array.from({ length: 11 }, (_, i) =>
    csvCandidate(i + 1, i === 0 || i === 10 ? "报价.csv" : `材料${i}.csv`),
  );
  fetchRequest.mockImplementation(async (input) => {
    const request = input as Request;
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/api/attachment-examples" && request.method === "POST") {
      writes.push(await request.json());
      return Response.json({ id: 1, recordNo: "HT-PAGES" }, { status: 201 });
    }
    expect(pathname).toBe("/api/attachment-examples/supplements/candidates");
    queries.push(searchParams);
    const page = Number(searchParams.get("page"));
    const matching = candidates.filter((file) =>
      file.originalName.includes(searchParams.get("keyword") ?? ""),
    );
    return Response.json({
      page,
      pageSize: 10,
      total: matching.length,
      items: matching.slice((page - 1) * 10, page * 10),
    });
  });
  await render(
    [
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ],
    <Example />,
  );
  await press("新建记录");
  const form = document.querySelector('[role="dialog"]')!;
  await typeNumber(form, "HT-PAGES");
  const trigger = fileTrigger("补充材料");
  const open = async () => {
    await act(async () => trigger.click());
    await waitForView(() => expect(pickerDialog()?.textContent).toContain("材料9.csv"));
  };
  const choose = async (name: string) => act(async () => candidateCheckbox(name).click());
  await open();
  await choose("User 1");
  await act(async () =>
    pickerDialog()!.querySelector<HTMLButtonElement>('[aria-label="下一页"]')!.click(),
  );
  await waitForView(() => expect(pickerDialog()?.textContent).toContain("User 11"));
  await choose("User 11");
  const search = pickerDialog()!.querySelector<HTMLInputElement>(
    'input[placeholder="搜索文件名"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "报价");
    search.dispatchEvent(new Event("input", { bubbles: true }));
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  await waitForView(() => expect(queries.at(-1)?.get("keyword")).toBe("报价"));
  await press("文件类型");
  const csv = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (option) => option.textContent === "CSV",
  );
  await act(async () => csv!.click());
  await waitForView(() => {
    expect(Object.fromEntries(queries.at(-1)!)).toEqual({
      keyword: "报价",
      fileType: ".csv",
      page: "1",
      pageSize: "10",
    });
    expect(candidateCheckbox("User 1").getAttribute("aria-checked")).toBe("true");
    expect(candidateCheckbox("User 11").getAttribute("aria-checked")).toBe("true");
  });
  expect(writes).toEqual([]);
  await choose("User 1");
  await choose("User 1");
  await press("确认选择");
  await waitForView(() => expect(document.activeElement).toBe(trigger));
  expect(form.textContent).toContain("2 / 5");
  await open();
  expect(candidateCheckbox("User 1").disabled).toBe(true);
  expect(pickerDialog()?.textContent).toContain("还可选择 3 个文件");
  await choose("User 2");
  await choose("User 3");
  await choose("User 4");
  expect(pickerDialog()?.textContent).toContain("还可选择 0 个文件");
  expect(candidateCheckbox("User 5").disabled).toBe(true);
  await choose("User 3");
  expect(candidateCheckbox("User 5").disabled).toBe(false);
  await choose("User 5");
  await press("确认选择");
  await press("保存");
  await waitForView(() =>
    expect(writes).toEqual([{ recordNo: "HT-PAGES", body: [], supplements: [11, 1, 2, 4, 5] }]),
  );
});

it("retries a mixed edit without replacing saved attachments, re-uploading confirmed files or losing order", async () => {
  const links = captureDownloads();
  const saved = csvCandidate(21, "原件.csv");
  const original = csvCandidate(22, "保留.csv");
  const chosen = csvCandidate(31, "报价.csv");
  const expired = csvCandidate(32, "失效.csv");
  const replacement = csvCandidate(33, "新版.csv");
  const local = { id: 47, originalName: "quote.txt", sizeBytes: 5, mimeType: "text/plain" };
  const writes: unknown[] = [];
  const uploads: string[] = [];
  let attempts = 0;
  fetchRequest.mockImplementation(async (input, init) => {
    if (init?.method === "PUT") {
      uploads.push((init.body as File).name);
      return new Response();
    }
    const request = input as Request;
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/api/attachment-examples/HT-RETRY":
        if (request.method === "PATCH") {
          writes.push(await request.json());
          if (writes.length === 1)
            return Response.json(
              {
                code: "VALIDATION_ERROR",
                message: "附件已不可用或您无权使用，请重新选择后再保存。",
              },
              { status: 400 },
            );
          return Response.json({ id: 9, recordNo: "HT-RETRY" });
        }
        return Response.json({
          id: 9,
          recordNo: "HT-RETRY",
          body: [],
          supplements:
            writes.length === 2 ? [original, chosen, local, replacement] : [saved, original],
        });
      case "/api/attachment-examples/HT-RETRY/supplements/21/download-url":
        return Response.json({ downloadUrl: "https://storage.example/original" });
      case "/api/attachment-examples/supplements/candidates": {
        expect(url.searchParams.get("recordNo")).toBe("HT-RETRY");
        const items = [saved, original, chosen, replacement, ...(writes.length ? [] : [expired])];
        return Response.json({ page: 1, pageSize: 10, total: items.length, items });
      }
      case "/api/files/presign-upload":
        if (++attempts === 1)
          return Response.json(
            { code: "BAD_REQUEST", message: "上传失败，请重试" },
            { status: 400 },
          );
        return Response.json({ fileId: 47, uploadUrl: "https://storage.example/47", headers: {} });
      case "/api/files/47/confirm":
        return Response.json({ ...local, status: "ready" });
      default:
        throw new Error(url.pathname);
    }
  });
  await render(
    [
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
    ],
    <Example initial="HT-RETRY" />,
  );
  await waitForView(() => expect(host.textContent).toContain("原件.csv"));
  await press("编辑");
  await waitForView(() =>
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("保留.csv"),
  );
  const dialog = document.querySelector('[role="dialog"]')!;
  const trigger = fileTrigger("补充材料");
  const open = async (remaining: number) => {
    await act(async () => trigger.click());
    await waitForView(() => expect(pickerDialog()?.textContent).toContain("新版.csv"));
    expect(pickerDialog()?.textContent).toContain(`还可选择 ${remaining} 个文件`);
  };
  const click = async (label: string) =>
    act(async () =>
      dialog.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
    );
  await selectFile();
  await open(2);
  expect(candidateCheckbox("User 21").disabled).toBe(true);
  await act(async () => candidateCheckbox("User 31").click());
  await act(async () => candidateCheckbox("User 32").click());
  expect(candidateCheckbox("User 33").disabled).toBe(true);
  await press("确认选择");
  await selectFile("overflow.txt");
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("最多可选择 5 个文件");
  await click("移除 原件.csv");
  await click("撤销移除 原件.csv");
  await click("上移 报价.csv");
  expect(dialog.textContent).toMatch(/原件\.csv.*保留\.csv.*报价\.csv.*quote\.txt.*失效\.csv/);
  await press("保存修改");
  await waitForView(() => expect(dialog.textContent).toContain("上传失败，请重试"));
  expect(writes).toEqual([]);
  await open(0);
  expect(candidateCheckbox("User 33").disabled).toBe(true);
  await act(async () =>
    Array.from(pickerDialog()!.querySelectorAll("button"))
      .find((button) => button.textContent === "取消")!
      .click(),
  );
  await click("重试上传 quote.txt");
  await waitForView(() => expect(dialog.textContent).toContain("已上传"));
  await press("保存修改");
  await waitForView(() => expect(document.body.textContent).toContain("请重新选择后再保存"));
  expect(writes).toEqual([{ supplements: [21, 22, 31, 47, 32] }]);
  await click("移除 原件.csv");
  await click("移除 失效.csv");
  await open(2);
  await act(async () => candidateCheckbox("User 21").click());
  await act(async () => candidateCheckbox("User 33").click());
  await press("确认选择");
  expect(dialog.textContent).toMatch(/原件\.csv.*保留\.csv.*报价\.csv.*quote\.txt.*新版\.csv/);
  await click("下载 原件.csv");
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/original"]);
  await click("移除 原件.csv");
  await press("保存修改");
  await waitForView(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(writes[1]).toEqual({ supplements: [22, 31, 47, 33] });
  expect(uploads).toEqual(["quote.txt"]);
  expect(host.textContent).toMatch(/保留\.csv.*报价\.csv.*quote\.txt.*新版\.csv/);
  expect(host.textContent).not.toContain("原件.csv");
});

it("keeps partially visible fields read-only while replacing the main document", async () => {
  const writes: unknown[] = [];
  const searches: URL[] = [];
  const original = {
    id: 10,
    originalName: "original.pdf",
    sizeBytes: 77,
    mimeType: "application/pdf",
  };
  const visible = { ...original, id: 20, originalName: "visible.pdf" };
  const replacement = { ...original, id: 11, originalName: "revision.pdf" };
  fetchRequest.mockImplementation(async (input) => {
    const request = input as Request;
    const url = new URL(request.url);
    if (request.method === "PATCH") {
      writes.push(await request.json());
      return Response.json({ id: 9, recordNo: "HT-MIXED" });
    }
    if (url.pathname.endsWith("/candidates")) {
      searches.push(url);
      return Response.json({
        total: 1,
        page: 1,
        pageSize: 10,
        items: [{ ...replacement, uploaderName: "Emma", createdAt: "2026-12-11T00:00:00.000Z" }],
      });
    }
    return Response.json({
      id: 9,
      recordNo: "HT-MIXED",
      body: [writes.length ? replacement : original],
      supplements: [visible],
      restrictedFields: ["supplements"],
    });
  });
  await render(
    [
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
    ],
    <Example initial="HT-MIXED" />,
  );
  await waitForView(() => expect(host.textContent).toContain("visible.pdf"));
  expect(host.textContent).toContain("此字段包含您无权查看的附件");
  await press("编辑");
  await waitForView(() =>
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("original.pdf"),
  );
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("visible.pdf");
  expect(dialog.querySelector('[aria-label="移除 visible.pdf"]')).toBeNull();
  expect(dialog.querySelectorAll('input[type="file"]')).toHaveLength(1);
  await act(async () => fileTrigger("正文").click());
  await waitForView(() => expect(document.body.textContent).toContain("revision.pdf"));
  expect(searches.at(-1)?.searchParams.get("recordNo")).toBe("HT-MIXED");
  await act(async () => document.querySelector<HTMLElement>('[role="radio"]')!.click());
  await press("确认选择");
  await waitForView(() => expect(dialog.textContent).toContain("待移除"));
  expect(dialog.textContent).toContain("revision.pdf");
  await press("保存修改");
  await waitForView(() => expect(writes).toEqual([{ body: [11] }]));
  await waitForView(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(host.textContent).toContain("visible.pdf");
  expect(host.textContent).toContain("revision.pdf");
});
