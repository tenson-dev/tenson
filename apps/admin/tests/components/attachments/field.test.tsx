// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createAgent } from "@ui-sdk/react/agent";
import { PERMISSIONS } from "@workspace/shared";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AttachmentField, useAttachmentField } from "@/components/attachment-field";
import messages from "@/i18n/messages/zh-CN";
import { AuthzProvider, type AuthzMe } from "@/lib/authz";

import { captureDownloads } from "../../support/downloads";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let field: ReturnType<typeof useAttachmentField>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  return bindTestRegionalPreferences();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function renderField(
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
  await act(async () => {
    root.render(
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
            <Example />
          </IntlProvider>
        </AuthzProvider>
      </QueryClientProvider>,
    );
  });
}

async function select(...files: File[]) {
  const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
  const data = new DataTransfer();
  for (const file of files) data.items.add(file);
  await act(async () => {
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function textFile(name: string) {
  return new File(["text"], name, { type: "text/plain" });
}

it("can discard a queued file without starting a transfer", async () => {
  const requests = vi.fn();
  vi.stubGlobal("fetch", requests);
  await renderField({ maxFiles: 1 });
  await select(textFile("报价.修订版.TXT"));
  expect(host.textContent).toContain("待上传");
  expect(host.textContent).toContain("报价.修订版.TXT");
  const agent = createAgent();
  const remove = agent
    .snapshot()
    .find((item) => item.label?.includes("移除") && item.label.includes("报价.修订版.TXT"));
  expect(remove).toBeDefined();
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: remove!.ref, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(host.textContent).not.toContain("报价.修订版.TXT");
  await expect(field.prepare()).resolves.toEqual([]);
  expect(requests).not.toHaveBeenCalled();
});

function mockStorage(confirm: (id: number, name: string) => Promise<Response>) {
  const names: string[] = [];
  const uploads: string[] = [];
  vi.stubGlobal("fetch", async (input: Request | string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      uploads.push((init.body as File).name);
      return new Response();
    }
    const request = input as Request;
    const url = new URL(request.url);
    if (url.pathname === "/api/files/presign-upload") {
      const { fileName } = (await request.json()) as { fileName: string };
      const fileId = names.push(fileName);
      return Response.json({
        fileId,
        uploadUrl: "https://storage.example/files/" + fileId,
        headers: { "Content-Type": "text/plain" },
      });
    }
    const match = url.pathname.match(/^\/api\/files\/(\d+)\/confirm$/);
    if (!match) throw new Error("Unexpected request " + url.pathname);
    const id = Number(match[1]);
    return confirm(id, names[id - 1]!);
  });
  return uploads;
}

function confirmed(id: number, originalName: string) {
  return Response.json({ id, originalName, sizeBytes: 4, mimeType: "text/plain", status: "ready" });
}

async function click(name: string) {
  const button = Array.from(host.querySelectorAll("button")).find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent).includes(name),
  );
  expect(button, host.textContent).toBeDefined();
  await act(async () => button!.click());
}

it("waits for an in-flight confirmation before saving, without uploading the same file twice", async () => {
  const confirmation = Promise.withResolvers<Response>();
  const requests = mockStorage(() => confirmation.promise);
  await renderField({ maxFiles: 1 });
  await select(textFile("first.txt"));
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

it("keeps success and order on partial failure, blocks saving, and retries only the failed file", async () => {
  const requests = mockStorage(async (id, name) =>
    name === "first.txt" && id < 3
      ? Response.json({ message: "确认失败" }, { status: 409 })
      : confirmed(name === "first.txt" ? 31 : 42, name),
  );
  await renderField({ maxFiles: 2 });
  await select(textFile("first.txt"), textFile("second.txt"));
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
  await renderField({
    maxFiles: 1,
    saved: {
      files: [{ id: 31, originalName: "original.txt", sizeBytes: 2, mimeType: "text/plain" }],
      requestDownload: vi.fn(),
    },
  });
  await select(textFile("revision.txt"));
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
  await renderField({ maxFiles: 1 });
  await select(textFile("A.txt"));
  await click("开始上传");
  await vi.waitFor(() => expect(requests).toEqual(["A.txt"]));
  await click("移除");
  await select(textFile("A.txt"));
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
  const requests = mockStorage(async (id, name) => confirmed(id, name));
  await renderField({ maxFiles: 2, maxSizeBytes: 5, allowedExtensions: [".txt"] });
  await select(new File(["pdf"], "附件.pdf", { type: "application/pdf" }));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("附件.pdf");
  await select(new File(["too long"], "大文件.txt", { type: "text/plain" }));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("5 B");
  await select(textFile("A.txt"));
  await select(textFile("B.txt"), textFile("C.txt"));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("C.txt");
  expect(host.querySelector("[role=alert]")?.textContent).toContain("2");
  expect(await prepare()).toHaveLength(2);
  expect(requests.sort()).toEqual(["A.txt", "B.txt"]);
});

it("only narrows the global upload limits even with extra extensions or a larger size configured", async () => {
  vi.stubGlobal("fetch", vi.fn());
  await renderField({
    maxFiles: 2,
    maxSizeBytes: 100 * 1024 * 1024,
    allowedExtensions: [".txt", ".exe"],
  });
  const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
  expect(input.accept).toBe(".txt");
  await select(new File(["bad"], "A.txt", { type: "application/octet-stream" }));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("A.txt");
  const big = textFile("big.txt");
  Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
  await select(big);
  expect(host.querySelector("[role=alert]")?.textContent).toContain("20.00 MB");
  expect(await prepare()).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it("offers a controlled download only after confirmation and with download permission", async () => {
  mockStorage(async (id, name) => confirmed(id, name));
  await renderField({ maxFiles: 1 }, [
    PERMISSIONS.SYSTEM_FILE_UPLOAD,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  ]);
  await select(textFile("first.txt"));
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
  await renderField({ maxFiles: 2 });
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
  const names = mockStorage(async (id, name) => confirmed(id, name));
  await renderField({ maxFiles: 1 });
  await select(textFile("original.txt"));
  expect(await prepare()).toEqual([1]);
  await select(textFile("invalid.exe"));
  expect(await prepare()).toEqual([1]);
  await select(textFile("replacement.txt"));
  expect(await prepare()).toEqual([2]);
  expect(names).toEqual(["original.txt", "replacement.txt"]);
});

it("does not let a User without upload permission queue a candidate", async () => {
  await renderField({ maxFiles: 1 }, [PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  expect(host.querySelector("input[type=file]")).toBeNull();
  expect(host.textContent).not.toContain("选择文件");
});

it("stops an outstanding save if the form has been closed during upload", async () => {
  const confirmation = Promise.withResolvers<Response>();
  const requests = mockStorage(() => confirmation.promise);
  await renderField({ maxFiles: 1 });
  await select(textFile("closing.txt"));
  await click("开始上传");
  const submission = field.prepare();
  await vi.waitFor(() => expect(requests).toEqual(["closing.txt"]));
  await act(async () => root.render(null));
  confirmation.resolve(confirmed(1, "closing.txt"));
  await expect(submission).resolves.toBeNull();
});

it("keeps saved files downloadable until save and undoes a removal in its original position", async () => {
  const requestDownload = vi.fn(async () => ({
    data: { downloadUrl: "https://storage.example/original" },
  }));
  const links = captureDownloads();
  await renderField(
    {
      maxFiles: 2,
      saved: {
        files: [
          { id: 31, originalName: "first.txt", sizeBytes: 3, mimeType: "text/plain" },
          { id: 42, originalName: "second.txt", sizeBytes: 6, mimeType: "text/plain" },
        ],
        requestDownload,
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

it("reorders saved and new files together, including a move while a confirmation is pending", async () => {
  const confirmation = Promise.withResolvers<Response>();
  const uploads = mockStorage(() => confirmation.promise);
  await renderField({
    maxFiles: 3,
    saved: {
      files: [
        { id: 31, originalName: "first.txt", sizeBytes: 3, mimeType: "text/plain" },
        { id: 42, originalName: "second.txt", sizeBytes: 6, mimeType: "text/plain" },
      ],
      requestDownload: vi.fn(),
    },
  });
  await click("下移 first.txt");
  expect(await prepare()).toEqual([42, 31]);
  await select(textFile("new.txt"));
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
  mockStorage(async (id, name) => confirmed(id, name));
  await renderField({
    maxFiles: 1,
    saved: {
      files: [{ id: 31, originalName: "original.txt", sizeBytes: 2, mimeType: "text/plain" }],
      requestDownload: vi.fn(),
    },
  });
  await select(textFile("invalid.exe"));
  expect(await prepare()).toEqual([31]);
  await select(textFile("new.txt"));
  expect(host.textContent).toContain("待移除");
  await click("撤销移除 original.txt");
  expect(await prepare()).toEqual([1]);
  await click("移除 new.txt");
  await click("撤销移除 original.txt");
  expect(await prepare()).toEqual([31]);
});

it("counts retained files against the multi-file limit and frees a slot on removal", async () => {
  mockStorage(async (id, name) => confirmed(id, name));
  await renderField({
    maxFiles: 2,
    saved: {
      files: [{ id: 41, originalName: "saved.txt", sizeBytes: 2, mimeType: "text/plain" }],
      requestDownload: vi.fn(),
    },
  });
  await select(textFile("one.txt"), textFile("two.txt"));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("two.txt");
  expect(await prepare()).toEqual([41, 1]);
  await click("移除 saved.txt");
  await select(textFile("two.txt"));
  await click("撤销移除 saved.txt");
  expect(await prepare()).toEqual([1, 2]);
});
