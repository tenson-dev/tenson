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

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

beforeEach(() => {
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
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assertion();
  });
}

async function press(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.textContent === label,
  );
  expect(button, document.body.textContent).toBeDefined();
  await act(async () => button!.click());
}

async function typeNumber(scope: ParentNode, value: string) {
  const input = scope.querySelector<HTMLInputElement>('input[name="recordNo"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function selectFile() {
  const input = document.querySelectorAll<HTMLInputElement>(
    '[role="dialog"] input[type="file"]',
  )[1]!;
  const files = new DataTransfer();
  files.items.add(new File(["quote"], "quote.txt", { type: "text/plain" }));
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
  const agent = createAgent();
  const button = agent.snapshot().find((item) => item.label?.includes("発注書.PDF"));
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
  const triggers = Array.from(form.querySelectorAll("button")).filter(
    (btn) => btn.textContent === "从文件管理选择",
  );
  expect(triggers).toHaveLength(1);
  const trigger = triggers[0]!;
  const picker = () => document.querySelectorAll('[role="dialog"]')[1];
  const agent = createAgent();
  async function open() {
    await act(async () => trigger.click());
    await waitForView(() => expect(picker()?.textContent).toContain("手册.pdf"));
    expect(picker()?.textContent).toMatch(/PDF.*1.00 KB.*李明/);
    expect(picker()?.textContent).toContain("5.00 MB");
    expect(picker()?.querySelector('[role="radio"]')?.getAttribute("aria-checked")).toBe("false");
  }
  const check = async () =>
    act(async () => picker()!.querySelector<HTMLElement>('[role="radio"]')!.click());
  await open();
  await check();
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  await waitForView(() => expect(picker()).toBeUndefined());
  expect(document.activeElement).toBe(trigger);
  expect(form.textContent).not.toContain("手册.pdf");
  await open();
  await check();
  const cancel = Array.from(picker()!.querySelectorAll("button")).find(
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
  await waitForView(() => expect(picker()?.textContent).toContain("手册.pdf"));
  await check();
  await press("确认选择");
  await waitForView(() => expect(picker()).toBeUndefined());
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
  await press("从文件管理选择");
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
