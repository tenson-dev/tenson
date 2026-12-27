// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, render as renderView, fireEvent, waitFor, within } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { act, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  AttachmentField,
  useAttachmentField,
  useStandaloneUploadQueue,
} from "@/components/attachments/attachment-field";
import { FileUploadAction } from "@/components/system/file-upload-action";
import messages from "@/i18n/messages/zh-CN";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";

import { captureDownloads } from "../../support/downloads";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls, presignedUpload } = await vi.hoisted(
  () => import("../../support/api-server"),
);
const agent = createAgent();
let host: HTMLDivElement;
let field: ReturnType<typeof useAttachmentField>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  return bindTestRegionalPreferences();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderField(
  options: Parameters<typeof useAttachmentField>[0],
  permissions: AuthzMe["permissions"] = [PERMISSIONS.SYSTEM_FILE_UPLOAD],
) {
  function Example() {
    field = useAttachmentField(options);
    return (
      <>
        <output>
          {field.count} / {field.maxFiles}
        </output>
        <AttachmentField field={field} />
      </>
    );
  }
  render(<Example />, permissions);
}

function render(children: ReactNode, permissions: AuthzMe["permissions"]) {
  renderView(
    <QueryClientProvider client={new QueryClient()}>
      <AuthzProvider
        initialAuthz={{
          userId: "user",
          deptId: 1,
          deptName: "研究部",
          deptPath: "1",
          roleCodes: ["staff"],
          permissions,
          dataScopes: [],
          isSuperAdmin: false,
        }}
      >
        <IntlProvider locale="zh-CN" messages={messages} timeZone="Asia/Shanghai">
          {children}
        </IntlProvider>
      </AuthzProvider>
    </QueryClientProvider>,
    { container: host },
  );
}

function select(...files: File[]) {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  fireEvent.change(input, { target: { files } });
}

function textFile(name: string) {
  return new File(["text"], name, { type: "text/plain" });
}

async function waitForStatus(row: Element, status: string) {
  await waitFor(() => expect(row.textContent).toContain(status));
}

type ConfirmUpload = (id: number, name: string) => Response | Promise<Response>;

function mockUploadApi(confirm: ConfirmUpload) {
  const presigned: ApiComponents["schemas"]["PresignUploadRequest"][] = [];
  server.use(
    api.post("/api/files/presign-upload", async ({ request, response }) => {
      const id = presigned.push(await request.json());
      return response(201).json(presignedUpload(id));
    }),
    api.post("/api/files/{id}/confirm", ({ params }) => {
      const id = Number(params.id);
      return confirm(id, presigned[id - 1]!.fileName);
    }),
  );
  return presigned;
}

async function openStandaloneUpload(confirm: ConfirmUpload = confirmed) {
  const presigned = mockUploadApi(confirm);
  const transfers: { file: File; request: XMLHttpRequest }[] = [];
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
    file,
  ) {
    transfers.push({ file: file as File, request: this });
  });

  const press = async (ref: string) => {
    await act(async () => {
      const result = await agent.act({ steps: [{ ref, action: "press" }] });
      expect(result.ok, result.error?.message).toBe(true);
    });
  };
  render(<FileUploadAction />, [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_UPLOAD]);
  await press("上传文件");
  const dialog = document.querySelector('[role="dialog"]')!;
  const finish = (request: XMLHttpRequest, status: number) => {
    Object.defineProperty(request, "status", { value: status });
    request.dispatchEvent(new Event("load"));
  };
  return { presigned, transfers, press, dialog, finish };
}

it("shows standalone upload progress per file and retries a failed PUT without repeating a successful upload", async () => {
  const { presigned, transfers, press, dialog, finish } = await openStandaloneUpload();
  select(textFile("A.txt"), textFile("B.txt"));
  expect(dialog.textContent).toMatch(/A\.txt.*B\.txt/);
  await press("开始上传");
  await vi.waitFor(() => expect(transfers).toHaveLength(2));
  const requestA = transfers.find(({ file }) => file.name === "A.txt")!.request;
  const requestB = transfers.find(({ file }) => file.name === "B.txt")!.request;
  await act(async () => {
    requestA.upload.dispatchEvent(
      new ProgressEvent("progress", { loaded: 2, total: 4, lengthComputable: true }),
    );
  });
  const rows = dialog.querySelectorAll("li");
  expect(rows[0]!.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("50");
  expect(rows[1]!.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("0");
  await act(async () => {
    finish(requestA, 200);
    requestB.dispatchEvent(new Event("error"));
  });
  await waitForStatus(rows[0]!, "已上传");
  expect(rows[1]!.textContent).toContain("上传失败");
  expect(rows[1]!.querySelector('[role="alert"]')?.textContent).toContain("检查网络后重试");
  await press("重试上传 B.txt");
  await vi.waitFor(() => expect(transfers).toHaveLength(3));
  await act(async () => finish(transfers[2]!.request, 200));
  await waitForStatus(rows[1]!, "已上传");
  expect(dialog.textContent).not.toContain("重试");
  expect(dialog.textContent).not.toContain("移除");
  expect(transfers.map(({ file }) => file.name).sort()).toEqual(["A.txt", "B.txt", "B.txt"]);
  expect(presigned.map(({ bizType }) => bizType)).toEqual([
    "standalone",
    "standalone",
    "standalone",
  ]);
});

it("waits for the scan before presenting a standalone upload as available", async () => {
  const result = Promise.withResolvers<Response>();
  const { transfers, press, dialog, finish } = await openStandaloneUpload((id, name) =>
    confirmed(id, name, "pending_scan"),
  );
  server.use(api.get("/api/files/{id}/upload-status", () => result.promise));
  select(textFile("original.txt"));
  await press("开始上传");
  await vi.waitFor(() => expect(transfers).toHaveLength(1));
  await act(async () => finish(transfers[0]!.request, 200));
  await waitForStatus(dialog, "正在安全检查");
  expect(dialog.textContent).not.toContain("已上传");
  result.resolve(confirmed(1, "original.txt"));
  await waitFor(() => expect(dialog.textContent).toContain("已上传"), { timeout: 3500 });
  expect(transfers).toHaveLength(1);
});

it("shows confirmation only once storage accepts the PUT, even if all bytes were sent", async () => {
  const confirmation = Promise.withResolvers<Response>();
  const { transfers, press, dialog, finish } = await openStandaloneUpload(
    () => confirmation.promise,
  );
  select(textFile("original.txt"));
  await press("开始上传");
  await vi.waitFor(() => expect(transfers).toHaveLength(1));
  const { request } = transfers[0]!;
  await act(async () => {
    request.upload.dispatchEvent(
      new ProgressEvent("progress", { loaded: 4, total: 4, lengthComputable: true }),
    );
  });
  expect(dialog.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("100");
  expect(dialog.textContent).toContain("正在上传");
  expect(dialog.textContent).not.toContain("正在确认");
  await act(async () => finish(request, 200));
  await waitForStatus(dialog, "正在确认");
  confirmation.resolve(confirmed(1, "original.txt"));
  await waitForStatus(dialog, "已上传");
});

it.each([
  "errors.uploadedFileMissing",
  "errors.uploadedFileSizeMismatch",
  "errors.uploadedFileSizeLimit",
  "errors.uploadedFileTypeMismatch",
])("reuploads only the rejected standalone file after %s", async (messageKey) => {
  const confirmations: number[] = [];
  const { presigned, transfers, press, dialog, finish } = await openStandaloneUpload((id, name) => {
    confirmations.push(id);
    return name === "B.txt" && id <= 2
      ? Response.json(
          { code: "VALIDATION_ERROR", messageKey, message: "文件校验失败" },
          { status: 400 },
        )
      : confirmed(id, name);
  });
  select(textFile("A.txt"), textFile("B.txt"));
  await press("开始上传");
  await vi.waitFor(() => expect(transfers).toHaveLength(2));
  await act(async () => {
    for (const { request } of transfers) finish(request, 200);
  });
  const [a, b] = dialog.querySelectorAll("li");
  await waitForStatus(a!, "已上传");
  await waitForStatus(b!, "文件校验失败");
  await press("重试上传 B.txt");
  await vi.waitFor(() => expect(transfers).toHaveLength(3));
  await act(async () => finish(transfers[2]!.request, 200));
  await waitForStatus(b!, "已上传");
  expect(presigned.map(({ fileName }) => fileName).sort()).toEqual(["A.txt", "B.txt", "B.txt"]);
  expect(transfers.map(({ file }) => file.name).sort()).toEqual(["A.txt", "B.txt", "B.txt"]);
  expect(confirmations.sort((a, b) => a - b)).toEqual([1, 2, 3]);
});

it("retries standalone confirmation with the same file ID after losing the response", async () => {
  const confirmations: number[] = [];
  const { presigned, transfers, press, dialog, finish } = await openStandaloneUpload((id, name) => {
    confirmations.push(id);
    if (confirmations.length === 1) return Response.error();
    return confirmed(id, name);
  });
  select(textFile("original.txt"));
  await press("开始上传");
  await vi.waitFor(() => expect(transfers).toHaveLength(1));
  await act(async () => finish(transfers[0]!.request, 200));
  await waitForStatus(dialog, "确认失败");
  await press("重试确认 original.txt");
  await waitForStatus(dialog, "已上传");
  expect(confirmations).toEqual([1, 1]);
  expect(transfers).toHaveLength(1);
  expect(presigned).toHaveLength(1);
});

it("does not create a replacement original if an uncertain confirmation is retried after deletion", async () => {
  const confirmations: number[] = [];
  const { presigned, transfers, press, dialog, finish } = await openStandaloneUpload((id) => {
    confirmations.push(id);
    if (confirmations.length === 1) return new Response(null, { status: 503 });
    return Response.json(
      { code: "NOT_FOUND", messageKey: "errors.fileExpired", message: "文件已失效" },
      { status: 404 },
    );
  });
  select(textFile("retired.txt"));
  await press("开始上传");
  await vi.waitFor(() => expect(transfers).toHaveLength(1));
  await act(async () => finish(transfers[0]!.request, 200));
  await waitForStatus(dialog, "确认失败");
  await press("重试确认 retired.txt");
  await waitForStatus(dialog, "文件已失效");
  expect(confirmations).toEqual([1, 1]);
  expect(transfers).toHaveLength(1);
  expect(presigned).toHaveLength(1);
  expect(dialog.querySelector('[aria-label="重试上传 retired.txt"]')).toBeNull();
});

it("keeps a confirmed upload successful when refreshing the file list fails", async () => {
  const { presigned, transfers, press, dialog, finish } = await openStandaloneUpload();
  select(textFile("retained.txt"));
  await press("开始上传");
  await vi.waitFor(() => expect(transfers).toHaveLength(1));
  vi.spyOn(QueryClient.prototype, "invalidateQueries").mockRejectedValueOnce(new Error("offline"));
  await act(async () => finish(transfers[0]!.request, 200));
  await waitForStatus(dialog, "已上传");
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
  expect(dialog.textContent).not.toContain("重试");
  expect(presigned).toHaveLength(1);
  expect(transfers).toHaveLength(1);
});

it("can discard a queued file without starting a transfer", async () => {
  renderField({ maxFiles: 1 });
  select(textFile("报价.修订版.TXT"));
  expect(host.textContent).toContain("待上传");
  expect(host.textContent).toContain("报价.修订版.TXT");
  const remove = agent
    .snapshot()
    .find(
      (item) =>
        !item.offPage && item.label?.includes("移除") && item.label.includes("报价.修订版.TXT"),
    );
  expect(remove).toBeDefined();
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: remove!.ref, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(host.textContent).not.toContain("报价.修订版.TXT");
  await expect(field.prepare()).resolves.toEqual([]);
  expect(calls).toHaveLength(0);
});

function mockStorage(confirm: ConfirmUpload = confirmed) {
  const presigned = mockUploadApi(confirm);
  const uploads: string[] = [];
  server.use(
    api.untyped.put("https://storage.example/:id", ({ params }) => {
      uploads.push(presigned[Number(params.id) - 1]!.fileName);
      return new Response(null, { headers: { "Access-Control-Allow-Origin": location.origin } });
    }),
  );
  return uploads;
}

function confirmed(id: number, originalName: string, status: "ready" | "pending_scan" = "ready") {
  return Response.json({
    id,
    originalName,
    sizeBytes: 4,
    mimeType: "text/plain",
    status,
    bizType: "general_attachment",
    deptId: 1,
    createdBy: "user",
    expiresAt: null,
    createdAt: "2026-12-12T00:33:00.000Z",
  } satisfies ApiComponents["schemas"]["FileItem"]);
}

async function click(name: string) {
  const button = within(host).getByRole("button", { name: (label) => label.includes(name) });
  await act(async () => button.click());
}

it("waits for an in-flight confirmation before saving, without uploading the same file twice", async () => {
  const confirmation = Promise.withResolvers<Response>();
  const requests = mockStorage(() => confirmation.promise);
  renderField({ maxFiles: 1 });
  select(textFile("first.txt"));
  await click("开始上传");
  expect(host.textContent).toContain("正在上传");
  const saved = vi.fn();
  const submission = field.prepare().then(saved);
  await vi.waitFor(() => expect(requests).toEqual(["first.txt"]));
  expect(saved).not.toHaveBeenCalled();
  await act(async () => {
    confirmation.resolve(confirmed(1, "first.txt"));
    await submission;
  });
  expect(host.textContent).toContain("已上传");
  expect(host.textContent).not.toContain("下载");
  expect(saved).toHaveBeenCalledExactlyOnceWith([1]);
  expect(requests).toEqual(["first.txt"]);
});

async function prepare() {
  let ids: number[] | null = null;
  await act(async () => {
    ids = await field.prepare();
  });
  return ids;
}

it("uploads a Business Attachment again if confirmation is lost before scanning begins", async () => {
  const confirmations: number[] = [];
  const requests = mockStorage((id, name) => {
    confirmations.push(id);
    return confirmations.length === 1 ? Response.error() : confirmed(id, name);
  });
  renderField({ maxFiles: 1 });
  select(textFile("draft.txt"));
  expect(await prepare()).toBeNull();
  await click("重试");
  expect(await prepare()).toEqual([2]);
  expect(confirmations).toEqual([1, 2]);
  expect(requests).toEqual(["draft.txt", "draft.txt"]);
});

it("resumes a confirmed Business Attachment after losing a scan response without a second PUT", async () => {
  const confirmations: number[] = [];
  const requests = mockStorage((id, name) => {
    confirmations.push(id);
    return confirmed(id, name, confirmations.length === 1 ? "pending_scan" : "ready");
  });
  server.use(api.get("/api/files/{id}/upload-status", () => Response.error()));
  renderField({ maxFiles: 1 });
  select(textFile("pending.txt"));
  expect(await prepare()).toBeNull();
  await click("重试");
  expect(await prepare()).toEqual([1]);
  expect(confirmations).toEqual([1, 1]);
  expect(requests).toEqual(["pending.txt"]);
});

it("keeps success and order on partial failure, blocks saving, and retries only the failed file", async () => {
  const requests = mockStorage(async (id, name) =>
    name === "first.txt" && id < 3
      ? Response.json({ message: "确认失败" }, { status: 409 })
      : confirmed(name === "first.txt" ? 31 : 42, name),
  );
  renderField({ maxFiles: 2 });
  select(textFile("first.txt"), textFile("second.txt"));
  expect(await prepare()).toBeNull();
  const rows = host.querySelectorAll("li");
  expect(rows[0]!.textContent).toContain("first.txt");
  expect(rows[0]!.textContent).toContain("确认失败");
  expect(rows[1]!.textContent).toContain("已上传");
  expect(host.textContent).toContain("1 / 2");
  expect(await prepare()).toBeNull();
  await click("重试");
  expect(await prepare()).toEqual([31, 42]);
  expect(host.textContent).toContain("2 / 2");
  expect(requests.sort()).toEqual(["first.txt", "first.txt", "second.txt"]);
});

it("reserves the failed replacement's slot for retry without counting it as a retained file", async () => {
  mockStorage(async (id, name) =>
    id === 1 ? Response.json({ message: "确认失败" }, { status: 409 }) : confirmed(id, name),
  );
  renderField({
    maxFiles: 1,
    saved: {
      files: [{ id: 31, originalName: "original.txt", sizeBytes: 2, mimeType: "text/plain" }],
      requestDownload: vi.fn(),
      requestPreview: vi.fn(),
    },
  });
  select(textFile("revision.txt"));
  expect(await prepare()).toBeNull();
  expect(host.textContent).toContain("0 / 1");
  await click("撤销移除 original.txt");
  expect(await prepare()).toBeNull();
  await click("重试");
  expect(await prepare()).toEqual([2]);
  expect(host.textContent).toContain("1 / 1");
});

it("excludes a removed item even when confirmation arrives after a same-name replacement", async () => {
  const old = Promise.withResolvers<Response>();
  const requests = mockStorage(async (id, name) => (id === 1 ? old.promise : confirmed(id, name)));
  renderField({ maxFiles: 1 });
  select(textFile("A.txt"));
  await click("开始上传");
  await vi.waitFor(() => expect(requests).toEqual(["A.txt"]));
  await click("移除");
  select(textFile("A.txt"));
  expect(await prepare()).toEqual([2]);
  await act(async () => {
    old.resolve(confirmed(1, "A.txt"));
  });
  expect(await prepare()).toEqual([2]);
  await click("移除");
  expect(await prepare()).toEqual([]);
  expect(requests).toEqual(["A.txt", "A.txt"]);
});

it("rejects files outside the field's format, size and count limits before uploading", async () => {
  const requests = mockStorage();
  renderField({ maxFiles: 2, maxSizeBytes: 5, allowedExtensions: [".txt"] });
  select(new File(["pdf"], "附件.pdf", { type: "application/pdf" }));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("附件.pdf");
  select(new File(["too long"], "大文件.txt", { type: "text/plain" }));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("5 B");
  select(textFile("A.txt"));
  select(textFile("B.txt"), textFile("C.txt"));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("C.txt");
  expect(host.querySelector("[role=alert]")?.textContent).toContain("2");
  expect(await prepare()).toHaveLength(2);
  expect(requests.sort()).toEqual(["A.txt", "B.txt"]);
});

it("only narrows the global upload limits even with extra extensions or a larger size configured", async () => {
  renderField({
    maxFiles: 2,
    maxSizeBytes: 100 * 1024 * 1024,
    allowedExtensions: [".txt", ".exe"],
  });
  const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
  expect(input.accept).toBe(".txt");
  select(new File(["bad"], "A.txt", { type: "application/octet-stream" }));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("A.txt");
  const big = textFile("big.txt");
  Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
  select(big);
  expect(host.querySelector("[role=alert]")?.textContent).toContain("20.00 MB");
  expect(await prepare()).toEqual([]);
  expect(calls).toHaveLength(0);
});

it("offers a controlled download only after confirmation and with download permission", async () => {
  mockStorage();
  renderField({ maxFiles: 1 }, [PERMISSIONS.SYSTEM_FILE_UPLOAD, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  select(textFile("first.txt"));
  expect(host.textContent).not.toContain("下载");
  expect(await prepare()).toEqual([1]);
  expect(host.textContent).toContain("下载");
});

it("allows a failed drop to be removed so only confirmed files are submitted", async () => {
  const names = mockStorage(async (id, name) =>
    name === "bad.txt"
      ? Response.json({ message: "该文件未确认" }, { status: 400 })
      : confirmed(id, name),
  );
  renderField({ maxFiles: 2 });
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(textFile("bad.txt"));
  dataTransfer.items.add(textFile("good.txt"));
  // happy-dom omits DragEvent.dataTransfer and reports MIME types instead of "Files".
  Object.defineProperty(dataTransfer, "types", { value: ["Files"] });
  const drop = new DragEvent("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: dataTransfer });
  await act(async () => {
    host.querySelector("[data-slot=file-input-dropzone]")!.dispatchEvent(drop);
  });
  expect(host.textContent).toContain("bad.txt");
  expect(host.textContent).toContain("good.txt");
  expect(await prepare()).toBeNull();
  await click("移除 bad.txt");
  expect(await prepare()).toEqual([names.indexOf("good.txt") + 1]);
  expect(names).toHaveLength(2);
});

it("replaces a single candidate without discarding it on a rejected selection", async () => {
  const names = mockStorage();
  renderField({ maxFiles: 1 });
  select(textFile("original.txt"));
  expect(await prepare()).toEqual([1]);
  select(textFile("invalid.exe"));
  expect(await prepare()).toEqual([1]);
  select(textFile("replacement.txt"));
  expect(await prepare()).toEqual([2]);
  expect(names).toEqual(["original.txt", "replacement.txt"]);
});

it("applies a narrower field rule to existing files before confirming a selection", async () => {
  const original = { id: 31, originalName: "valid.txt", sizeBytes: 5, mimeType: "text/plain" };
  const items = [
    { ...original, uploaderArchived: true },
    { ...original, id: 32, originalName: "large.txt", sizeBytes: 6, uploaderArchived: false },
    {
      ...original,
      id: 33,
      originalName: "archive.zip",
      mimeType: "application/zip",
      uploaderArchived: false,
    },
  ].map((file) => ({
    ...file,
    uploaderName: "Alex",
    createdAt: "2026-12-11T00:00:00.000Z",
  }));
  function Example() {
    field = useAttachmentField({ maxFiles: 2, maxSizeBytes: 5, allowedExtensions: [".txt"] });
    return (
      <AttachmentField
        field={field}
        queryCandidates={() => ({
          queryKey: ["documents"],
          queryFn: async () => ({ page: 1, pageSize: 10, items, total: 3 }),
        })}
      />
    );
  }
  render(<Example />, [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  await click("从文件管理选择");
  await waitForStatus(document.body, "valid.txt");
  expect(document.body.textContent).not.toContain("已归档");
  const choices = document.querySelectorAll<HTMLButtonElement>('li [role="checkbox"]');
  expect(Array.from(choices, (item) => item.disabled)).toEqual([false, true, true]);
  await act(async () => choices[0]!.click());
  const confirm = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "确认选择",
  );
  await act(async () => confirm!.click());
  expect(await prepare()).toEqual([31]);
});

it("offers no file selection for a local-only field even with file management Permissions", async () => {
  renderField({ maxFiles: 1 }, [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  expect(host.textContent).not.toContain("从文件管理选择");
  expect(host.querySelector("input[type=file]")).toBeNull();
  expect(host.textContent).not.toContain("选择文件");
});

it("does not notify an unmounted Standalone File queue after confirmation", async () => {
  const onUploaded = vi.fn();
  function Queue() {
    field = useStandaloneUploadQueue(onUploaded);
    return null;
  }
  const confirmation = Promise.withResolvers<Response>();
  const confirm = vi.fn(() => confirmation.promise);
  mockStorage(confirm);
  render(<Queue />, [PERMISSIONS.SYSTEM_FILE_UPLOAD]);
  act(() => field.select([textFile("closing.txt")]));
  act(() => field.start());
  const submission = field.prepare();
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  cleanup();
  confirmation.resolve(confirmed(1, "closing.txt"));
  await submission;
  expect(onUploaded).not.toHaveBeenCalled();
});

it("stops an outstanding save if the form has been closed during upload", async () => {
  const confirmation = Promise.withResolvers<Response>();
  const requests = mockStorage(() => confirmation.promise);
  renderField({ maxFiles: 1 });
  select(textFile("closing.txt"));
  await click("开始上传");
  const submission = field.prepare();
  await vi.waitFor(() => expect(requests).toEqual(["closing.txt"]));
  cleanup();
  confirmation.resolve(confirmed(1, "closing.txt"));
  await expect(submission).resolves.toBeNull();
});

it("keeps saved files downloadable until save and undoes a removal in its original position", async () => {
  const requestDownload = vi.fn(async () => ({
    data: { downloadUrl: "https://storage.example/original" },
  }));
  const links = captureDownloads();
  renderField(
    {
      maxFiles: 2,
      saved: {
        files: [
          { id: 31, originalName: "first.txt", sizeBytes: 3, mimeType: "text/plain" },
          { id: 42, originalName: "second.txt", sizeBytes: 6, mimeType: "text/plain" },
        ],
        requestDownload,
        requestPreview: vi.fn(),
      },
    },
    [PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
  );
  expect(host.textContent).toContain("已保存");
  await click("移除 first.txt");
  expect(host.querySelector("s")?.textContent).toBe("first.txt");
  expect(host.textContent).toContain("待移除");
  expect(host.textContent).toContain("保存后");
  expect(await prepare()).toEqual([42]);
  await click("下载 first.txt");
  expect(requestDownload).toHaveBeenCalledWith(31);
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/original"]);
  await click("撤销移除 first.txt");
  expect(host.textContent).not.toContain("待移除");
  expect(await prepare()).toEqual([31, 42]);
});

it("ignores moves involving a removed entry or the same entry without publishing a change", () => {
  const onValueChange = vi.fn();
  renderField({ maxFiles: 2, onValueChange });
  const file = textFile("first.txt");
  select(file, textFile("removed.txt"));
  const kept = field.sortable[0]!;
  const removed = field.sortable[1]!;
  act(() => field.toggleRemoval(removed));
  onValueChange.mockClear();
  act(() => {
    field.move(kept, kept);
    field.move(removed, kept);
    field.move(kept, removed);
  });
  expect(field.value).toEqual([file]);
  expect(onValueChange).not.toHaveBeenCalled();
});

it("reorders saved and new files together, including a move while a confirmation is pending", async () => {
  const confirmation = Promise.withResolvers<Response>();
  const uploads = mockStorage(() => confirmation.promise);
  renderField({
    maxFiles: 3,
    saved: {
      files: [
        { id: 31, originalName: "first.txt", sizeBytes: 3, mimeType: "text/plain" },
        { id: 42, originalName: "second.txt", sizeBytes: 6, mimeType: "text/plain" },
      ],
      requestDownload: vi.fn(),
      requestPreview: vi.fn(),
    },
  });
  await click("下移 first.txt");
  expect(await prepare()).toEqual([42, 31]);
  select(textFile("new.txt"));
  await click("开始上传");
  await click("上移 new.txt");
  expect(host.textContent).toMatch(/second\.txt.*new\.txt.*first\.txt/);
  await act(async () => confirmation.resolve(confirmed(1, "new.txt")));
  expect(await prepare()).toEqual([42, 1, 31]);
  await click("移除 new.txt");
  await click("下移 second.txt");
  expect(await prepare()).toEqual([31, 42]);
  expect(uploads).toEqual(["new.txt"]);
});

it("replaces the single saved file only on valid selection and reserves its slot until the candidate is removed", async () => {
  mockStorage();
  renderField({
    maxFiles: 1,
    saved: {
      files: [{ id: 31, originalName: "original.txt", sizeBytes: 2, mimeType: "text/plain" }],
      requestDownload: vi.fn(),
      requestPreview: vi.fn(),
    },
  });
  select(textFile("invalid.exe"));
  expect(await prepare()).toEqual([31]);
  select(textFile("new.txt"));
  expect(host.textContent).toContain("待移除");
  await click("撤销移除 original.txt");
  expect(await prepare()).toEqual([1]);
  await click("移除 new.txt");
  await click("撤销移除 original.txt");
  expect(await prepare()).toEqual([31]);
});

it("counts retained files against the multi-file limit and frees a slot on removal", async () => {
  mockStorage();
  renderField({
    maxFiles: 2,
    saved: {
      files: [{ id: 41, originalName: "saved.txt", sizeBytes: 2, mimeType: "text/plain" }],
      requestDownload: vi.fn(),
      requestPreview: vi.fn(),
    },
  });
  select(textFile("one.txt"), textFile("two.txt"));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("two.txt");
  expect(await prepare()).toEqual([41, 1]);
  await click("移除 saved.txt");
  select(textFile("two.txt"));
  await click("撤销移除 saved.txt");
  expect(await prepare()).toEqual([1, 2]);
});
