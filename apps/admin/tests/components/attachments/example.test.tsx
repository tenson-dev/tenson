// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { Toaster } from "@tenson/ui/components/toast";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import {
  fireEvent,
  cleanup,
  render as renderView,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAgent } from "@ui-sdk/react/agent";
import { act, type ReactNode, useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AttachmentExample } from "@/components/attachments/attachment-example";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { loadAdminMessages } from "@/i18n/messages";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";

import { captureDownloads } from "../../support/downloads";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls, presignedUpload } = await vi.hoisted(
  () => import("../../support/api-server"),
);
let user: ReturnType<typeof userEvent.setup>;

const agent = createAgent();
let host: HTMLDivElement;

beforeEach(() => {
  // Without the browser top layer, happy-dom moves every dialog to body and hides nested form bugs.
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  user = userEvent.setup();
  host = document.createElement("div");
  document.body.append(host);
  return bindTestRegionalPreferences();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(
  permissions: AuthzMe["permissions"],
  children: ReactNode,
  locale: Locale = "zh-CN",
) {
  const messages = await loadAdminMessages(locale);
  renderView(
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
    { container: host },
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
      requestPreview={vi.fn()}
    />,
    "ja-JP",
  );
  return requestDownload;
}

function Example({ initial }: { initial?: string }) {
  const [recordNo, setRecordNo] = useState(initial);
  return <AttachmentExample recordNo={recordNo} onOpen={setRecordNo} />;
}

async function press(label: string) {
  await user.click(screen.getByRole("button", { name: label }));
}

function fileTrigger(label: string, action = "从文件管理选择") {
  return within(attachmentGroup(label)).getByRole<HTMLButtonElement>("button", { name: action });
}
function attachmentGroup(label: string) {
  return screen.getByRole("group", { name: label });
}
async function typeNumber(scope: HTMLElement, value: string) {
  const input = within(scope).getByRole("textbox");
  await user.clear(input);
  await user.type(input, value);
}
function selectFile(fileName = "quote.txt") {
  const input = attachmentGroup("补充材料").querySelector<HTMLInputElement>("input[type=file]")!;
  fireEvent.change(input, {
    target: { files: [new File(["quote"], fileName, { type: "text/plain" })] },
  });
}

const recordPath = "/api/attachment-examples/{recordNo}";
const candidatePath = "/api/attachment-examples/{field}/candidates";
const downloadPath = "/api/attachment-examples/{recordNo}/{field}/{fileId}/download-url";
const createPath = "/api/attachment-examples";

function downloadUrlResponse(
  fileId: number,
  fileName: string,
  downloadUrl: string,
  sizeBytes: number,
  mimeType: string,
) {
  return {
    fileId,
    fileName,
    downloadUrl,
    sizeBytes,
    mimeType,
    expiresInSeconds: 300,
    expiresAt: "2026-12-12T00:38:00.000Z",
  };
}

function uploadQuote() {
  return api.untyped.put(
    "https://storage.example/47",
    async ({ request }) =>
      new Response(null, {
        status: (await request.text()) === "quote" ? 200 : 400,
        headers: { "Access-Control-Allow-Origin": location.origin },
      }),
  );
}

function confirmQuote() {
  return api.post("/api/files/{id}/confirm", ({ response }) =>
    response(200).json({
      id: 47,
      originalName: "quote.txt",
      sizeBytes: 5,
      mimeType: "text/plain",
      status: "ready",
      bizType: "general_attachment",
      deptId: 1,
      createdBy: "reader",
      createdAt: "2026-12-12T00:33:00.000Z",
      expiresAt: null,
    }),
  );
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
    .find((item) => !item.offPage && item.label === "発注書.PDF をダウンロード");
  expect(button).toBeDefined();
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: button!.ref, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(requestDownload).toHaveBeenCalledExactlyOnceWith(2);
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/order"]);
});

it("opens the record by number without file management permission and downloads through its own field", async () => {
  const links = captureDownloads();
  server.use(
    api.get(recordPath, ({ response }) =>
      response(200).json({
        id: 4,
        recordNo: "HT-17",
        body: [{ id: 44, originalName: "main.pdf", mimeType: "application/pdf", sizeBytes: 123 }],
        supplements: [
          { id: 32, originalName: "offer.txt", mimeType: "text/plain", sizeBytes: 203 },
        ],
      }),
    ),
    api.get("/api/attachment-examples/{recordNo}/{field}/{fileId}/preview-url", ({ response }) =>
      response(200).json({ previewUrl: "https://storage.example/preview" }),
    ),
    api.untyped.get(
      "https://storage.example/preview",
      () =>
        new Response("Order summary", {
          headers: { "Access-Control-Allow-Origin": location.origin },
        }),
    ),
    api.get(downloadPath, ({ response }) =>
      response(200).json(
        downloadUrlResponse(32, "offer.txt", "https://storage.example/offer", 203, "text/plain"),
      ),
    ),
  );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
    <Example initial="HT-17" />,
    "en-US",
  );
  await waitFor(() => expect(host.textContent).toContain("offer.txt"));
  expect(host.textContent).toContain("HT-17");
  expect(host.textContent).toMatch(/Main document.*main.pdf.*Supporting documents.*offer.txt/);
  expect(host.textContent).not.toContain("New record");
  expect(calls.map((r) => new URL(r.url).pathname)).toEqual(["/api/attachment-examples/HT-17"]);
  await user.click(screen.getByRole("button", { name: "Preview offer.txt" }));
  await screen.findByText("Order summary");
  expect(calls.map((r) => new URL(r.url).pathname)).toContain(
    "/api/attachment-examples/HT-17/supplements/32/preview-url",
  );
  expect(links).toHaveLength(0);
  await user.keyboard("{Escape}");
  await act(async () => screen.getByRole("button", { name: "Download offer.txt" }).click());
  await waitFor(() =>
    expect(new URL(calls.at(-1)!.url).pathname).toBe(
      "/api/attachment-examples/HT-17/supplements/32/download-url",
    ),
  );
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/offer"]);
});

it("validates a record number before lookup and shows an empty field for a record without attachments", async () => {
  server.use(
    api.get(recordPath, ({ response }) =>
      response(200).json({ id: 7, recordNo: "HT-18", body: [], supplements: [] }),
    ),
  );
  await render([PERMISSIONS.EXAMPLE_ATTACHMENT_READ], <Example />);
  await press("打开记录");
  expect(host.querySelector('input[aria-invalid="true"]')).not.toBeNull();
  expect(calls).toHaveLength(0);
  await typeNumber(host, " HT-18 ");
  await press("打开记录");
  await waitFor(() => expect(host.textContent).toContain("暂无附件"));
  expect(host.textContent).toContain("HT-18");
  expect(host.textContent).not.toContain("新建记录");
  expect(new URL(calls[0]!.url).pathname).toBe("/api/attachment-examples/HT-18");
});

it("clears previously visible files when a fresh lookup of the same number loses access", async () => {
  server.use(
    api.get(
      recordPath,
      ({ response }) =>
        response(200).json({
          id: 15,
          recordNo: "HT-15",
          body: [],
          supplements: [
            { id: 31, originalName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 960 },
          ],
        }),
      { once: true },
    ),
    api.get(recordPath, () =>
      Response.json({ code: "NOT_FOUND", message: "找不到记录" }, { status: 404 }),
    ),
  );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
    <Example initial="HT-15" />,
  );
  await waitFor(() => expect(host.textContent).toContain("plan.pdf"));
  await typeNumber(host, "HT-15");
  await press("打开记录");
  await waitFor(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("找不到记录"),
  );
  expect(host.textContent).not.toContain("plan.pdf");
  expect(host.textContent).not.toContain("下载");
});

it("does not read a record after a create-only User saves it without upload permission", async () => {
  let submitted: unknown;
  server.use(
    api.post(createPath, async ({ request, response }) => {
      submitted = await request.json();
      return response(201).json({ id: 17, recordNo: "B-01" });
    }),
  );
  const onOpen = vi.fn();
  await render([PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE], <AttachmentExample onOpen={onOpen} />);
  expect(host.textContent).not.toContain("打开记录");
  await press("新建记录");
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector('input[type="file"]')).toBeNull();
  expect(dialog.textContent).toContain("您没有上传文件的权限。");
  expect(dialog.textContent).not.toContain("从文件管理选择");
  await press("保存");
  expect(dialog.querySelector('input[aria-invalid="true"]')).not.toBeNull();
  expect(calls).toHaveLength(0);
  await typeNumber(dialog, "B-01");
  await press("保存");
  await waitFor(() => expect(document.body.textContent).toContain("记录已保存"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
  expect(calls).toHaveLength(1);
  expect(calls[0]!.method).toBe("POST");
  expect(submitted).toEqual({ recordNo: "B-01", body: [], supplements: [] });
});

it("discards the draft without uploading or creating a record on cancel", async () => {
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE, PERMISSIONS.SYSTEM_FILE_UPLOAD],
    <Example />,
  );
  await press("新建记录");
  await typeNumber(screen.getByRole("dialog"), "HT-20");
  selectFile();
  expect(document.body.textContent).toContain("quote.txt");
  await press("取消");
  await press("放弃改动");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await press("新建记录");
  expect(
    document.querySelector<HTMLInputElement>('[role="dialog"] input[name="recordNo"]')!.value,
  ).toBe("");
  expect(document.body.textContent).not.toContain("quote.txt");
  expect(calls).toHaveLength(0);
});

it("labels each attachment field and links a failed upload to its field error on blur", async () => {
  server.use(
    api.post("/api/files/presign-upload", () =>
      Response.json({ code: "BAD_REQUEST", message: "无法上传报价" }, { status: 400 }),
    ),
  );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE, PERMISSIONS.SYSTEM_FILE_UPLOAD],
    <Example />,
  );
  await press("新建记录");
  const dialog = screen.getByRole("dialog");
  await typeNumber(dialog, "HT-VALIDATE");
  selectFile();
  await press("开始上传（1）");
  await waitFor(() => expect(dialog.textContent).toContain("无法上传报价"));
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
  await waitFor(() => expect(supplements!.getAttribute("aria-invalid")).toBe("true"));
  expect(
    document.getElementById(supplements!.getAttribute("aria-describedby")!)?.textContent,
  ).toContain("重试");
  expect(body!.getAttribute("aria-invalid")).toBeNull();
  await press("移除 quote.txt");
  await waitFor(() => expect(supplements!.getAttribute("aria-invalid")).toBeNull());
  expect(supplements!.getAttribute("aria-describedby")).toBeNull();
});

it("keeps the confirmed file after a duplicate record number and opens the corrected record after save", async () => {
  const saved: unknown[] = [];
  server.use(
    uploadQuote(),
    api.post("/api/files/presign-upload", ({ response }) =>
      response(201).json(presignedUpload(47)),
    ),
    confirmQuote(),
    api.post(createPath, async ({ request, response }) => {
      saved.push(await request.json());
      if (saved.length === 1) {
        return Response.json({ code: "CONFLICT", message: "单号已存在" }, { status: 409 });
      }
      return response(201).json({ id: 9, recordNo: "HT-19" });
    }),
    api.get(recordPath, ({ response }) =>
      response(200).json({
        id: 9,
        recordNo: "HT-19",
        body: [],
        supplements: [{ id: 47, originalName: "quote.txt", sizeBytes: 5, mimeType: "text/plain" }],
      }),
    ),
  );
  await render(
    [
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
    ],
    <Example />,
  );
  await press("新建记录");
  const dialog = screen.getByRole("dialog");
  await typeNumber(dialog, "HT-18");
  selectFile();
  await press("保存");
  await waitFor(() => {
    expect(saved).toEqual([{ recordNo: "HT-18", body: [], supplements: [47] }]);
    expect(dialog.textContent).toContain("已上传");
    expect(document.body.textContent).toContain("单号已存在");
    expect(dialog.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false);
  });
  await typeNumber(dialog, "HT-19");
  await press("保存");
  await waitFor(() => expect(host.textContent).toContain("HT-19"));
  expect(calls.filter((request) => request.method === "PUT").map((request) => request.url)).toEqual(
    ["https://storage.example/47"],
  );
  expect(saved.at(1)).toEqual({ recordNo: "HT-19", body: [], supplements: [47] });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(host.textContent).toContain("quote.txt");
  expect(host.textContent).toContain("5 B");
});

it("reopens the latest record after cancel so removing an original file retains a concurrent addition", async () => {
  const original = { id: 21, originalName: "original.txt", sizeBytes: 4, mimeType: "text/plain" };
  const added = { ...original, id: 22, originalName: "added.txt" };
  let supplements = [original];
  const updates: unknown[] = [];
  server.use(
    api.patch(recordPath, async ({ request, response }) => {
      updates.push(await request.json());
      supplements = [added];
      return response(200).json({ id: 17, recordNo: "HT-EDIT" });
    }),
    api.get(recordPath, ({ response }) =>
      response(200).json({ id: 17, recordNo: "HT-EDIT", body: [], supplements }),
    ),
  );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE],
    <Example initial="HT-EDIT" />,
  );
  const dialog = () => screen.queryByRole("dialog");
  await waitFor(() => expect(host.textContent).toContain("original.txt"));
  await press("编辑");
  await waitFor(() => expect(dialog()?.textContent).toContain("original.txt"));
  await press("取消");
  supplements = [original, added];
  await press("编辑");
  await waitFor(() => expect(dialog()?.textContent).toContain("added.txt"));
  await act(async () =>
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="移除 original.txt"]')!.click(),
  );
  await press("保存修改");
  await waitFor(() =>
    expect(updates).toEqual([{ expected: { supplements: [21, 22] }, supplements: [22] }]),
  );
  await waitFor(() => expect(dialog()).toBeNull());
  expect(host.textContent).toContain("added.txt");
});

it("keeps stale attachments out of the editor while access is rechecked and after it is denied", async () => {
  const next = Promise.withResolvers<Response>();
  server.use(
    api.get(
      recordPath,
      ({ response }) =>
        response(200).json({
          id: 17,
          recordNo: "HT-EDIT",
          body: [{ id: 21, originalName: "main.txt", sizeBytes: 4, mimeType: "text/plain" }],
          supplements: [],
        }),
      { once: true },
    ),
    api.get(recordPath, () => next.promise),
  );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE],
    <Example initial="HT-EDIT" />,
  );
  await waitFor(() => expect(host.textContent).toContain("main.txt"));
  await press("编辑");
  await waitFor(() => expect(document.body.textContent).not.toContain("main.txt"));
  expect(screen.queryByRole("dialog")).toBeNull();
  next.resolve(Response.json({ code: "FORBIDDEN", message: "无权查看记录" }, { status: 403 }));
  await waitFor(() => expect(host.textContent).toContain("无权查看记录"));
  expect(document.body.textContent).not.toContain("main.txt");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("cancels an edit without a write and submits only the cleared field again after a failed save", async () => {
  const requests: unknown[] = [];
  const original = { id: 21, originalName: "main.txt", sizeBytes: 4, mimeType: "text/plain" };
  server.use(
    api.patch(recordPath, async ({ request, response }) => {
      requests.push(await request.json());
      if (requests.length === 1)
        return Response.json({ code: "BAD_REQUEST", message: "保存失败" }, { status: 400 });
      return response(200).json({ id: 17, recordNo: "HT-EDIT" });
    }),
    api.get(recordPath, ({ response }) =>
      response(200).json({
        id: 17,
        recordNo: "HT-EDIT",
        body: requests.length === 2 ? [] : [original],
        supplements: [{ ...original, id: 22, originalName: "other.txt" }],
      }),
    ),
  );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE],
    <Example initial="HT-EDIT" />,
  );
  await waitFor(() => expect(host.textContent).toContain("main.txt"));
  expect(host.textContent).not.toContain("删除");
  const remove = async () =>
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="移除 main.txt"]')!.click(),
    );
  await press("编辑");
  await remove();
  expect(screen.queryByRole("dialog")?.textContent).toContain("0 / 1");
  await press("取消");
  await press("放弃改动");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(requests).toEqual([]);
  await press("编辑");
  expect(screen.queryByRole("dialog")?.textContent).toContain("1 / 1");
  await remove();
  await press("保存修改");
  await waitFor(() => expect(document.body.textContent).toContain("保存失败"));
  expect(host.textContent).toContain("main.txt");
  expect(screen.queryByRole("dialog")?.textContent).toContain("待移除");
  await press("保存修改");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(requests).toEqual([
    { expected: { body: [21] }, body: [] },
    { expected: { body: [21] }, body: [] },
  ]);
  expect(host.textContent).not.toContain("main.txt");
  expect(host.textContent).toContain("other.txt");
});

it("requires confirmation before deleting and closes the selected record on success", async () => {
  const requests = () =>
    calls.map((request) => request.method + " " + new URL(request.url).pathname);
  server.use(
    api.get(recordPath, ({ response }) =>
      response(200).json({ id: 31, recordNo: "HT-DELETE", body: [], supplements: [] }),
    ),
    api.delete(recordPath, ({ response }) => response(200).json({ id: 31, recordNo: "HT-DELETE" })),
  );
  await render(
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE],
    <Example initial="HT-DELETE" />,
  );
  await waitFor(() => expect(host.textContent).toContain("HT-DELETE"));
  expect(host.textContent).not.toContain("编辑");
  await press("删除");
  await press("取消");
  expect(requests()).toEqual(["GET /api/attachment-examples/HT-DELETE"]);
  await press("删除");
  await press("确认删除");
  await waitFor(() => expect(host.textContent).not.toContain("HT-DELETE"));
  expect(requests()).toEqual([
    "GET /api/attachment-examples/HT-DELETE",
    "DELETE /api/attachment-examples/HT-DELETE",
  ]);
  expect(host.textContent).toContain("打开记录");
});

it.each([
  [
    "en-US",
    "Edit",
    "Remove document.txt",
    "Pending removal",
    "Undo removal of document.txt",
    "Saved",
  ],
  ["ja-JP", "編集", "document.txt を削除", "削除予定", "document.txt の削除を取り消す", "保存済み"],
] as const)(
  "shows removal and undo in the current Locale (%s)",
  async (locale, edit, remove, pending, undo, saved) => {
    server.use(
      api.get(recordPath, ({ response }) =>
        response(200).json({
          id: 41,
          recordNo: "HT-I18N",
          body: [{ id: 9, originalName: "document.txt", sizeBytes: 52, mimeType: "text/plain" }],
          supplements: [],
        }),
      ),
    );
    await render(
      [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE],
      <Example initial="HT-I18N" />,
      locale,
    );
    await waitFor(() => expect(host.textContent).toContain("document.txt"));
    await press(edit);
    const dialog = screen.getByRole("dialog");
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
  server.use(
    api.post(createPath, async ({ request, response }) => {
      writes.push(await request.json());
      return response(201).json({ id: 15, recordNo: "HT-PICK" });
    }),
    api.get(candidatePath, ({ request, response }) => {
      searches.push(new URL(request.url));
      return response(200).json({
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
            uploaderArchived: false,
            createdAt: "2026-12-10T10:00:00.000Z",
          },
        ],
      });
    }),
  );
  await render(
    [
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
    ],
    <Example />,
  );
  await press("新建记录");
  const form = screen.getByRole("dialog");
  await typeNumber(form, "HT-PICK");
  expect(form.querySelector('input[type="file"]')).toBeNull();
  expect(form.textContent).not.toContain("您没有上传文件的权限。");
  const trigger = fileTrigger("正文");
  async function open() {
    await act(async () => trigger.click());
    await waitFor(() => expect(pickerDialog()?.textContent).toContain("手册.pdf"));
    expect(pickerDialog()?.textContent).toContain("1.00 KB");
    expect(pickerDialog()?.textContent).not.toContain("李明");
    expect(pickerDialog()?.querySelector("table")).toBeNull();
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
  await waitFor(() => expect(pickerDialog()).toBeUndefined());
  expect(document.activeElement).toBe(trigger);
  expect(form.textContent).not.toContain("手册.pdf");
  await open();
  await check();
  const cancel = Array.from(pickerDialog()!.querySelectorAll("button")).find(
    (button) => button.textContent === "取消",
  );
  await act(async () => cancel!.click());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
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
  await waitFor(() => expect(searches.at(-1)?.searchParams.get("keyword")).toBe("手册"));
  await waitFor(() => expect(pickerDialog()?.textContent).toContain("手册.pdf"));
  await check();
  await press("确认选择");
  await waitFor(() => expect(pickerDialog()).toBeUndefined());
  expect(document.activeElement).toBe(trigger);
  expect(form.textContent).toContain("手册.pdf");
  expect(writes).toEqual([]);
  await press("保存");
  await waitFor(() =>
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
    uploaderArchived: false,
    createdAt: "2026-12-11T00:00:00.000Z",
  };
}

const pickerDialog = () => screen.queryAllByRole("dialog", { hidden: true })[1];

function candidateCheckbox(size: string) {
  const tile = Array.from(pickerDialog()!.querySelectorAll("li")).find((item) =>
    item.textContent?.includes(size),
  );
  const checkbox = tile?.querySelector<HTMLButtonElement>('[role="checkbox"]');
  expect(checkbox, size).toBeTruthy();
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
    server.use(
      api.get(candidatePath, ({ response }) =>
        response(200).json({ page: 1, pageSize: 10, total: 1, items: [csvCandidate(1)] }),
      ),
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
      await waitFor(() => expect(pickerDialog()?.textContent).toContain("报价.csv"));
      const dialog = pickerDialog()!;
      expect(dialog.textContent).not.toContain("支持的文件格式");
      expect(dialog.textContent).toContain("10.00 MB");
      expect(dialog.querySelector<HTMLInputElement>("input[placeholder]")?.form).toBeNull();
      const first = candidateCheckbox("101 B");
      expect(first.getAttribute("aria-checked")).toBe("false");
      await act(async () => {
        first.focus();
        first.click();
      });
      expect(first.getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement === candidateCheckbox("101 B")).toBe(true);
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
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(document.body.textContent).not.toContain("报价.csv");
    }
    for (const request of calls) {
      expect(new URL(request.url).pathname).toBe("/api/attachment-examples/supplements/candidates");
    }
  },
);

it("keeps same-name selections across pages, keyword and type without duplicates or uploads", async () => {
  const writes: unknown[] = [];
  const queries: URLSearchParams[] = [];
  const candidates = Array.from({ length: 11 }, (_, i) =>
    csvCandidate(i + 1, i === 0 || i === 10 ? "报价.csv" : `材料${i}.csv`),
  );
  server.use(
    api.post(createPath, async ({ request, response }) => {
      writes.push(await request.json());
      return response(201).json({ id: 1, recordNo: "HT-PAGES" });
    }),
    api.get(candidatePath, ({ request, response }) => {
      const { pathname, searchParams } = new URL(request.url);
      expect(pathname).toBe("/api/attachment-examples/supplements/candidates");
      queries.push(searchParams);
      const page = Number(searchParams.get("page"));
      const matching = candidates.filter((file) =>
        file.originalName.includes(searchParams.get("keyword") ?? ""),
      );
      return response(200).json({
        page,
        pageSize: 10,
        total: matching.length,
        items: matching.slice((page - 1) * 10, page * 10),
      });
    }),
  );
  await render(
    [
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ],
    <Example />,
  );
  await press("新建记录");
  const form = screen.getByRole("dialog");
  await typeNumber(form, "HT-PAGES");
  const trigger = fileTrigger("补充材料");
  const open = async () => {
    await act(async () => trigger.click());
    await waitFor(() => expect(pickerDialog()?.textContent).toContain("材料9.csv"));
  };
  const choose = async (name: string) => act(async () => candidateCheckbox(name).click());
  await open();
  await choose("101 B");
  await act(async () =>
    pickerDialog()!.querySelector<HTMLButtonElement>('[aria-label="下一页"]')!.click(),
  );
  await waitFor(() => expect(pickerDialog()?.textContent).toContain("111 B"));
  await choose("111 B");
  await user.type(within(pickerDialog()!).getByPlaceholderText("搜索文件名"), "报价{Enter}");
  await waitFor(() => expect(queries.at(-1)?.get("keyword")).toBe("报价"));
  await press("文件类型");
  await user.click(screen.getByRole("option", { name: "CSV" }));
  await waitFor(() => {
    expect(Object.fromEntries(queries.at(-1)!)).toEqual({
      keyword: "报价",
      fileType: ".csv",
      page: "1",
      pageSize: "10",
    });
    expect(candidateCheckbox("101 B").getAttribute("aria-checked")).toBe("true");
    expect(candidateCheckbox("111 B").getAttribute("aria-checked")).toBe("true");
  });
  expect(writes).toEqual([]);
  await choose("101 B");
  await choose("101 B");
  await press("确认选择");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(form.textContent).toContain("2 / 5");
  await open();
  expect(candidateCheckbox("101 B").disabled).toBe(true);
  expect(pickerDialog()?.textContent).toContain("还可选择 3 个文件");
  await choose("102 B");
  await choose("103 B");
  await choose("104 B");
  expect(pickerDialog()?.textContent).toContain("还可选择 0 个文件");
  expect(candidateCheckbox("105 B").disabled).toBe(true);
  await choose("103 B");
  expect(candidateCheckbox("105 B").disabled).toBe(false);
  await choose("105 B");
  await press("确认选择");
  await press("保存");
  await waitFor(() =>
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
  const presignedNames: string[] = [];
  let attempts = 0;
  server.use(
    api.patch(recordPath, async ({ request, response }) => {
      writes.push(await request.json());
      if (writes.length === 1)
        return Response.json(
          {
            code: "VALIDATION_ERROR",
            message: "附件已不可用或您无权使用，请重新选择后再保存。",
          },
          { status: 400 },
        );
      return response(200).json({ id: 9, recordNo: "HT-RETRY" });
    }),
    api.get(recordPath, ({ response }) =>
      response(200).json({
        id: 9,
        recordNo: "HT-RETRY",
        body: [],
        supplements:
          writes.length === 2 ? [original, chosen, local, replacement] : [saved, original],
      }),
    ),
    api.get(downloadPath, ({ response }) =>
      response(200).json(
        downloadUrlResponse(
          21,
          saved.originalName,
          "https://storage.example/original",
          saved.sizeBytes,
          saved.mimeType,
        ),
      ),
    ),
    api.get(candidatePath, ({ query, response }) => {
      expect(query.get("recordNo")).toBe("HT-RETRY");
      const items = [saved, original, chosen, replacement, ...(writes.length ? [] : [expired])];
      return response(200).json({ page: 1, pageSize: 10, total: items.length, items });
    }),
    api.post("/api/files/presign-upload", async ({ request, response }) => {
      if (++attempts === 1)
        return Response.json({ code: "BAD_REQUEST", message: "上传失败，请重试" }, { status: 400 });
      presignedNames.push((await request.json()).fileName);
      return response(201).json(presignedUpload(47));
    }),
    uploadQuote(),
    confirmQuote(),
  );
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
  await waitFor(() => expect(host.textContent).toContain("原件.csv"));
  await press("编辑");
  await waitFor(() => expect(screen.queryByRole("dialog")?.textContent).toContain("保留.csv"));
  const dialog = screen.getByRole("dialog");
  const trigger = fileTrigger("补充材料");
  const open = async (remaining: number) => {
    await act(async () => trigger.click());
    await waitFor(() => expect(pickerDialog()?.textContent).toContain("新版.csv"));
    expect(pickerDialog()?.textContent).toContain(`还可选择 ${remaining} 个文件`);
  };
  const click = async (label: string) =>
    act(async () =>
      dialog.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
    );
  selectFile();
  await open(2);
  expect(candidateCheckbox("121 B").disabled).toBe(true);
  await act(async () => candidateCheckbox("131 B").click());
  await act(async () => candidateCheckbox("132 B").click());
  expect(candidateCheckbox("133 B").disabled).toBe(true);
  await press("确认选择");
  selectFile("overflow.txt");
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("最多可选择 5 个文件");
  await click("移除 原件.csv");
  await click("撤销移除 原件.csv");
  await click("上移 报价.csv");
  expect(dialog.textContent).toMatch(/原件\.csv.*保留\.csv.*报价\.csv.*quote\.txt.*失效\.csv/);
  await press("保存修改");
  await waitFor(() => expect(dialog.textContent).toContain("上传失败，请重试"));
  expect(writes).toEqual([]);
  await open(0);
  expect(candidateCheckbox("133 B").disabled).toBe(true);
  await act(async () =>
    Array.from(pickerDialog()!.querySelectorAll("button"))
      .find((button) => button.textContent === "取消")!
      .click(),
  );
  await click("重试上传 quote.txt");
  await waitFor(() => expect(dialog.textContent).toContain("已上传"));
  await press("保存修改");
  await waitFor(() => expect(document.body.textContent).toContain("请重新选择后再保存"));
  expect(writes).toEqual([
    { expected: { supplements: [21, 22] }, supplements: [21, 22, 31, 47, 32] },
  ]);
  await click("移除 原件.csv");
  await click("移除 失效.csv");
  await open(2);
  await act(async () => candidateCheckbox("121 B").click());
  await act(async () => candidateCheckbox("133 B").click());
  await press("确认选择");
  expect(dialog.textContent).toMatch(/原件\.csv.*保留\.csv.*报价\.csv.*quote\.txt.*新版\.csv/);
  await click("下载 原件.csv");
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/original"]);
  await click("移除 原件.csv");
  await press("保存修改");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(writes[1]).toEqual({ expected: { supplements: [21, 22] }, supplements: [22, 31, 47, 33] });
  expect(presignedNames).toEqual(["quote.txt"]);
  expect(calls.filter((request) => request.method === "PUT")).toHaveLength(1);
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
  server.use(
    api.patch(recordPath, async ({ request, response }) => {
      writes.push(await request.json());
      return response(200).json({ id: 9, recordNo: "HT-MIXED" });
    }),
    api.get(candidatePath, ({ request, response }) => {
      searches.push(new URL(request.url));
      return response(200).json({
        total: 1,
        page: 1,
        pageSize: 10,
        items: [
          {
            ...replacement,
            uploaderName: "Emma",
            uploaderArchived: false,
            createdAt: "2026-12-11T00:00:00.000Z",
          },
        ],
      });
    }),
    api.get(recordPath, ({ response }) =>
      response(200).json({
        id: 9,
        recordNo: "HT-MIXED",
        body: [writes.length ? replacement : original],
        supplements: [visible],
        restrictedFields: ["supplements"],
      }),
    ),
  );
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
  await waitFor(() => expect(host.textContent).toContain("visible.pdf"));
  expect(host.textContent).toContain("此字段包含您无权查看的附件");
  await press("编辑");
  await waitFor(() => expect(screen.queryByRole("dialog")?.textContent).toContain("original.pdf"));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("visible.pdf");
  expect(dialog.querySelector('[aria-label="移除 visible.pdf"]')).toBeNull();
  expect(dialog.querySelectorAll('input[type="file"]')).toHaveLength(1);
  await act(async () => fileTrigger("正文").click());
  await waitFor(() => expect(document.body.textContent).toContain("revision.pdf"));
  expect(searches.at(-1)?.searchParams.get("recordNo")).toBe("HT-MIXED");
  await act(async () => document.querySelector<HTMLElement>('[role="radio"]')!.click());
  await press("确认选择");
  await waitFor(() => expect(dialog.textContent).toContain("待移除"));
  expect(dialog.textContent).toContain("revision.pdf");
  await press("保存修改");
  await waitFor(() => expect(writes).toEqual([{ expected: { body: [10] }, body: [11] }]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(host.textContent).toContain("visible.pdf");
  expect(host.textContent).toContain("revision.pdf");
});
