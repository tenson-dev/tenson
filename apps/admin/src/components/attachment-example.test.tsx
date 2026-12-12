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

import { captureDownloads } from "../../test-utils/downloads";
import { bindTestRegionalPreferences } from "../../test-utils/regional-preferences";
import { loadAdminMessages } from "../i18n/messages";
import { AuthzProvider, type AuthzMe } from "../lib/authz";
import { AttachmentExample } from "./attachment-example";
import { AttachmentList } from "./attachment-list";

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
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="file"]')!;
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
  expect(host.textContent).toContain("Supporting documents");
  expect(host.textContent).not.toContain("New record");
  expect(requests).toEqual(["/api/attachment-examples/HT-17"]);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label*="offer.txt"]')!.click(),
  );
  expect(requests.at(-1)).toBe("/api/attachment-examples/HT-17/supplements/32/download-url");
  expect(links.map((link) => link.href)).toEqual(["https://storage.example/offer"]);
});

it("validates a record number before lookup and shows an empty field for a record without attachments", async () => {
  fetchRequest.mockResolvedValueOnce(Response.json({ id: 7, recordNo: "HT-18", supplements: [] }));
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
  await expect(request.json()).resolves.toEqual({ recordNo: "B-01", supplements: [] });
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
    expect(saved).toEqual([{ recordNo: "HT-18", supplements: [47] }]);
    expect(dialog.textContent).toContain("已上传");
    expect(document.body.textContent).toContain("单号已存在");
    expect(dialog.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false);
  });
  await typeNumber(dialog, "HT-19");
  await press("保存");
  await waitForView(() => expect(host.textContent).toContain("HT-19"));
  expect(uploaded).toEqual(["https://storage.example/47"]);
  expect(saved.at(1)).toEqual({ recordNo: "HT-19", supplements: [47] });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).toContain("quote.txt");
  expect(host.textContent).toContain("5 B");
});
