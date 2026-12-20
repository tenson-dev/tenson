// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AttachmentReceipt } from "@tenson/agent/client";
import {
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  PERMISSIONS,
  type MessageAttachment,
} from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentAttachmentComposer } from "@/components/agent/attachment-composer";
import messages from "@/i18n/messages/zh-CN";
import { AuthzProvider, type AuthzMe } from "@/lib/authz";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { agentAttachmentCapabilities, api, server, calls, presignedUpload } = await vi.hoisted(
  () => import("../../support/api-server"),
);
const base = "/api/agents/{agentId}/threads/{threadId}/attachments";
const ready = {
  fileStatus: "ready",
  probeStatus: "not_required",
  facts: null,
  processingMode: "text",
  canSend: true,
  reasonCode: null,
} as const;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.use(agentAttachmentCapabilities());
  return bindTestRegionalPreferences();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openAttachmentMenu() {
  fireEvent.click(await screen.findByRole("button", { name: "添加附件" }));
  return screen.findByRole("menuitem", { name: "从可用文件选择" });
}

function setup(permissions: AuthzMe["permissions"] = [...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS]) {
  const send = vi.fn(
    async (_text: string, _files: MessageAttachment[]): Promise<AttachmentReceipt> => ({
      accepted: false,
    }),
  );
  const plain = vi.fn();
  const requests: XMLHttpRequest[] = [];
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (this: XMLHttpRequest) {
    requests.push(this);
  });
  let sequence = 0;
  server.use(
    api.post(`${base}/presign-upload`, ({ response }) =>
      response(201).json(presignedUpload(++sequence)),
    ),
    api.post(`${base}/{fileId}/confirm`, ({ params, response }) =>
      response(200).json({ ...ready, fileId: Number(params.fileId) }),
    ),
  );
  const client = new QueryClient();
  const composer = (modelId?: string) => (
    <QueryClientProvider client={client}>
      <AuthzProvider
        initialAuthz={{
          userId: "alice",
          deptId: 1,
          deptPath: "1",
          deptName: "研发",
          isSuperAdmin: false,
          permissions,
          dataScopes: [],
          roleCodes: ["staff"],
        }}
      >
        <IntlProvider locale="zh-CN" messages={messages} timeZone="Asia/Shanghai">
          <AgentAttachmentComposer
            agentId="copilot"
            threadId="existing"
            modelOverride={modelId ? { modelId, reasoningEffort: "high" } : undefined}
            onSend={plain}
            onSendAttachments={send}
            loading={false}
            streaming={false}
            onStop={vi.fn()}
            labels={{ message: "消息", send: "发送", stop: "停止" }}
          />
        </IntlProvider>
      </AuthzProvider>
    </QueryClientProvider>
  );
  const view = render(composer());
  const box = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.change(box, { target: { value: "核对报价" } });
  async function select(...names: string[]) {
    await screen.findByRole("button", { name: "添加附件" });
    const input = view.container.querySelector("input[type=file]")!;
    // The first queue update runs in a microtask after the change event.
    await act(async () => {
      fireEvent.change(input, {
        target: {
          files: names.map(
            (name) =>
              new File(["text"], name, {
                type: name.endsWith(".pdf") ? "application/pdf" : "text/plain",
              }),
          ),
        },
      });
    });
  }
  async function finish(index: number) {
    await waitFor(() => expect(requests[index]).toBeDefined());
    const request = requests[index]!;
    await act(async () => {
      Object.defineProperty(request, "status", { value: 200 });
      request.dispatchEvent(new Event("load"));
      request.dispatchEvent(new Event("loadend"));
    });
  }
  return {
    requests,
    box,
    select,
    finish,
    send,
    plain,
    button: screen.getByRole<HTMLButtonElement>("button", { name: "发送" }),
    selectModel: (modelId?: string) => view.rerender(composer(modelId)),
    unmount: view.unmount,
  };
}

it("waits for scan approval, keeps duplicates distinguishable, and clears only after acceptance", async () => {
  const { requests, box, select, finish, send, plain, button } = setup();
  server.use(
    api.post(
      `${base}/{fileId}/confirm`,
      ({ params, response }) =>
        response(200).json({
          ...ready,
          fileId: Number(params.fileId),
          fileStatus: "pending_scan",
          reasonCode: "SCAN_PENDING",
          canSend: false,
        }),
      { once: true },
    ),
    api.get(`${base}/{fileId}/upload-status`, ({ params, response }) =>
      response(200).json({ ...ready, fileId: Number(params.fileId) }),
    ),
  );
  await select("报价.txt", "报价.txt");
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => {
    requests[0]!.upload.dispatchEvent(
      new ProgressEvent("progress", { loaded: 2, total: 4, lengthComputable: true }),
    );
  });
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
  await finish(0);
  await screen.findByText("正在安全检查…");
  expect(button.disabled).toBe(true);
  expect(screen.getByRole("button", { name: "移除 第 2 项，报价.txt" })).toBeDefined();
  await waitFor(() => expect(requests).toHaveLength(2), { timeout: 4000 });
  await finish(1);
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith("核对报价", [
      expect.objectContaining({ fileId: 1 }),
      expect.objectContaining({ fileId: 2 }),
    ]),
  );
  expect(plain).not.toHaveBeenCalled();
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(box.value).toBe("核对报价");
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  send.mockResolvedValueOnce({ accepted: true, reconstruct: false });
  fireEvent.click(button);
  await waitFor(() => expect(box.value).toBe(""));
  expect(screen.queryByRole("listitem")).toBeNull();
});

it("cancels the active PUT and abandons queued requests on exit", async () => {
  const { select, requests, unmount } = setup();
  const abort = vi.spyOn(XMLHttpRequest.prototype, "abort");
  await select("first.txt", "second.txt");
  await waitFor(() => expect(requests).toHaveLength(1));
  unmount();
  expect(abort).toHaveBeenCalledOnce();
  expect(calls.filter((request) => request.url.endsWith("/presign-upload"))).toHaveLength(1);
});

it("leaves plain text usable without file download Permission", () => {
  const { plain, button } = setup([PERMISSIONS.AGENT_CHAT]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "添加附件" })).toBeNull();
  fireEvent.click(button);
  expect(plain).toHaveBeenCalledWith("核对报价");
  expect(calls).toHaveLength(0);
});

it("keeps plain text usable and restores both attachment actions after retrying capabilities", async () => {
  server.use(
    api.get(
      `${base}/capabilities`,
      ({ response }) => response(503).json({ code: "SERVICE_UNAVAILABLE", message: "请重试" }),
      { once: true },
    ),
  );
  const { plain, button } = setup();
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "添加附件" })).toBeNull();
  fireEvent.click(button);
  expect(plain).toHaveBeenCalledWith("核对报价");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await openAttachmentMenu();
  expect(screen.getByRole("menuitem", { name: "上传本地文件" })).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("blocks an unavailable item without retrying the same reservation or losing the question", async () => {
  const { box, select, finish, send, button } = setup();
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ params, response }) =>
      response(200).json({
        ...ready,
        fileId: Number(params.fileId),
        canSend: false,
      }),
    ),
  );
  await select("blocked.txt");
  await finish(0);
  await screen.findByText("附件暂不可用，请移除后重新选择。");
  expect(button.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: /重试/ })).toBeNull();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "移除 blocked.txt" }));
  expect(button.disabled).toBe(false);
  expect(box.value).toBe("核对报价");
});

it("limits the queue to five and rejects unsupported formats before signing", async () => {
  const { select, requests, button } = setup();
  await select("other.zip");
  expect(screen.getByRole("alert").textContent).toContain("other.zip");
  expect(calls.some((request) => request.url.endsWith("/presign-upload"))).toBe(false);
  await select("1.txt", "2.txt", "3.txt", "4.txt", "5.txt", "6.txt");
  expect(screen.getByRole("alert").textContent).toContain("6.txt");
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(button.disabled).toBe(true);
});

it("preserves the question and all four eligible files when one of five is denied at submission", async () => {
  const { box, select, finish, button, send, requests } = setup();
  await select("one.txt", "two.txt", "three.txt", "four.txt", "five.txt");
  for (let i = 0; i < 5; i++) await finish(i);
  await waitFor(() => expect(button.disabled).toBe(false));
  send.mockResolvedValueOnce({
    accepted: false,
    status: 403,
    details: {
      invalidAttachments: [{ fileId: 3, code: "UNAVAILABLE" }],
    },
  });
  fireEvent.click(button);
  const failed = await screen.findByText(messages.shell.copilot.attachmentUnavailable);
  expect(failed.closest("li")?.textContent).toContain("three.txt");
  expect(screen.getAllByText(/可发送/)).toHaveLength(4);
  expect(box.value).toBe("核对报价");
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "移除 three.txt" }));
  expect(button.disabled).toBe(false);
  send.mockResolvedValueOnce({ accepted: false, status: 429, retryAfter: "21" });
  fireEvent.click(button);
  expect(await screen.findByText(messages.shell.copilot.attachmentThrottled)).toBeDefined();
  expect(box.value).toBe("核对报价");
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  send.mockResolvedValueOnce({ accepted: true, reconstruct: false });
  fireEvent.click(button);
  await waitFor(() => expect(box.value).toBe(""));
  expect(send.mock.lastCall?.[1].map((file) => file.fileId)).toEqual([1, 2, 4, 5]);
  expect(requests).toHaveLength(5);
});

const candidates = [41, 42].map((id) => ({
  id,
  fileId: id,
  originalName: `item-${id}.txt`,
  mimeType: "text/plain",
  sizeBytes: 4,
  uploaderName: "Editor",
  uploaderArchived: false,
  createdAt: "2026-12-01T12:00:00.000Z",
  source: "general_attachment" as const,
  restriction: null,
  ...ready,
}));

it("chooses previously uploaded files in selection order without upload or file list Permission or PUT", async () => {
  const { button, send, requests, box } = setup([
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  ]);
  server.use(
    api.get(`${base}/candidates`, ({ response }) =>
      response(200).json({ items: candidates, total: 2, page: 1, pageSize: 10 }),
    ),
    api.post(`${base}/candidates/check`, ({ response }) =>
      response(200).json(candidates.map(({ fileId }) => ({ fileId, ...ready }))),
    ),
  );
  const pick = await openAttachmentMenu();
  expect(screen.queryByRole("menuitem", { name: "上传本地文件" })).toBeNull();
  fireEvent.click(pick);
  for (const id of [42, 41]) {
    fireEvent.click(await screen.findByRole("checkbox", { name: new RegExp(`item-${id}`) }));
  }
  fireEvent.click(screen.getByRole("button", { name: "确认选择" }));
  await waitFor(() => expect(screen.getAllByText(/可发送/)).toHaveLength(2));
  expect(screen.queryByRole("button", { name: /^(上移|下移) / })).toBeNull();
  send.mockResolvedValueOnce({
    accepted: false,
    status: 403,
    details: { invalidAttachments: [{ fileId: 41, code: "UNAVAILABLE" }] },
  });
  fireEvent.click(button);
  expect(
    (await screen.findByText(messages.shell.copilot.attachmentUnavailable)).closest("li")
      ?.textContent,
  ).toContain("item-41.txt");
  expect(box.value).toBe("核对报价");
  expect(send.mock.lastCall?.[1].map((file) => file.fileId)).toEqual([42, 41]);
  expect(requests).toHaveLength(0);
  expect(calls.filter((request) => request.url.endsWith("/presign-upload"))).toHaveLength(0);
});

it("keeps a pending batch alive for its remaining file and retries only that file after a transient failure", async () => {
  const { button, requests, send } = setup();
  const checks: unknown[] = [];
  const first = Promise.withResolvers<void>();
  server.use(
    api.get(`${base}/candidates`, ({ response }) =>
      response(200).json({ items: candidates, total: 2, page: 1, pageSize: 10 }),
    ),
    api.post(`${base}/candidates/check`, async ({ request, response }) => {
      checks.push(await request.json());
      if (checks.length === 1) {
        await first.promise;
        return response(503).json({ code: "SERVICE_UNAVAILABLE", message: "请重试检查" });
      }
      return response(200).json([{ ...ready, fileId: 42 }]);
    }),
  );
  fireEvent.click(await openAttachmentMenu());
  for (const { originalName } of candidates) {
    fireEvent.click(await screen.findByRole("checkbox", { name: new RegExp(originalName) }));
  }
  fireEvent.click(screen.getByRole("button", { name: "确认选择" }));
  await waitFor(() => expect(checks).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "移除 item-41.txt" }));
  first.resolve();
  expect(button.disabled).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "重新检查 item-42.txt" }));
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  expect(checks).toEqual([{ attachmentIds: [41, 42] }, { attachmentIds: [42] }]);
  expect(send.mock.lastCall?.[1].map((file) => file.fileId)).toEqual([42]);
  expect(requests).toHaveLength(0);
});

const animation = {
  ...ready,
  fileId: 1,
  processingMode: "image",
  probeStatus: "passed",
  facts: { kind: "image", width: 32, height: 32, frames: 2, modelBytes: 60 },
} as const;
const inspection = {
  ...animation,
  probeStatus: "pending",
  canSend: false,
  facts: null,
  reasonCode: "PROBE_PENDING",
} as const;

it("retains the question on paste and retries an interrupted image inspection without another upload", async () => {
  const { button, box, finish, requests } = setup();
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ response }) => response(200).json(inspection), {
      once: true,
    }),
    api.post(`${base}/{fileId}/confirm`, ({ response }) => response(200).json(animation)),
    api.get(`${base}/{fileId}/upload-status`, ({ response }) =>
      response(200).json({ ...inspection, probeStatus: "failed", reasonCode: "PROBE_FAILED" }),
    ),
  );
  await screen.findByRole("button", { name: "添加附件" });
  const data = new DataTransfer();
  expect(fireEvent.paste(box, { clipboardData: data })).toBe(true);
  data.items.add(new File(["animation"], "motion.gif", { type: "image/gif" }));
  await act(async () => {
    expect(fireEvent.paste(box, { clipboardData: data })).toBe(false);
  });
  await finish(0);
  expect(button.disabled).toBe(true);
  await screen.findByText("正在检查…");
  const retry = await screen.findByRole(
    "button",
    { name: "重新检查 motion.gif" },
    { timeout: 3000 },
  );
  fireEvent.click(retry);
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(screen.getByText(/仅分析首帧/).textContent).toContain("处理后的图片");
  expect(requests).toHaveLength(1);
  expect(box.value).toBe("核对报价");
});

it("checks a selected image and polls only that file before enabling confirmation", async () => {
  const { button } = setup();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const candidate = {
    ...candidates[0]!,
    id: 1,
    mimeType: "image/gif",
    originalName: "motion.gif",
    ...inspection,
    probeStatus: "missing" as const,
    restriction: "检查后可选择",
  };
  const polls: unknown[] = [];
  server.use(
    api.get(`${base}/candidates`, ({ response }) =>
      response(200).json({ items: [candidate], total: 1, page: 1, pageSize: 10 }),
    ),
    api.post(`${base}/candidates/check`, ({ response }) => response(202).json([inspection]), {
      once: true,
    }),
    api.post(`${base}/candidates/check`, ({ response }) => response(200).json([animation])),
    api.post(`${base}/status`, async ({ request, response }) => {
      polls.push(await request.json());
      return response(200).json([animation]);
    }),
    api.get(`${base}/candidates/{fileId}/preview-url`, ({ response }) =>
      response(200).json({ previewUrl: "https://storage.example/1" }),
    ),
    api.untyped.get(
      "https://storage.example/1",
      () => new Response("image", { headers: { "Access-Control-Allow-Origin": location.origin } }),
    ),
  );
  fireEvent.click(await openAttachmentMenu());
  const option = await screen.findByRole("checkbox", { name: /motion.gif/ });
  fireEvent.click(option);
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "确认选择" });
  expect(confirm.disabled).toBe(true);
  await waitFor(() => expect(confirm.disabled).toBe(false), { timeout: 3000 });
  expect(polls).toEqual([{ attachmentIds: [1] }]);
  expect(calls.some((request) => request.url.endsWith("/preview-url"))).toBe(false);
  fireEvent.click(confirm);
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(await screen.findByText(/仅分析首帧/)).toBeDefined();
  const image = await screen.findByRole<HTMLImageElement>("presentation");
  const url = image.src;
  expect(url).toMatch(/^blob:/);
  fireEvent.click(screen.getByRole("button", { name: "移除 motion.gif" }));
  expect(revoke).toHaveBeenCalledWith(url);
});

function pdf(fileId: number, processingMode: "pdfText" | "pdfFile" | "pdfInline" | "pdfImages") {
  return {
    ...ready,
    fileId,
    probeStatus: "passed" as const,
    facts: { kind: "pdf" as const, pages: 7, textPages: [1, 5, 7], textCharacters: 130 },
    processingMode,
  };
}

it("rechecks a PDF in place when switching models and sends only after the new mode is visible", async () => {
  const { select, selectModel, finish, button, box, requests } = setup();
  const modelId = crypto.randomUUID();
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ response }) => response(200).json(pdf(1, "pdfImages"))),
    api.post(`${base}/status`, ({ request, response }) =>
      response(200).json([
        pdf(
          1,
          new URL(request.url).searchParams.get("modelId") === modelId ? "pdfImages" : "pdfText",
        ),
      ]),
    ),
  );
  selectModel(modelId);
  await select("报价.pdf");
  await finish(0);
  await screen.findByText(/第 2–4、6 页将按图片读取/);
  selectModel();
  expect(button.disabled).toBe(true);
  await screen.findByText(/按页读取 PDF 文字/);
  selectModel(modelId);
  expect(button.disabled).toBe(true);
  await screen.findByText(/第 2–4、6 页将按图片读取/);
  expect(button.disabled).toBe(false);
  expect(requests).toHaveLength(1);
  expect(box.value).toBe("核对报价");
  for (const path of ["capabilities", "presign-upload", "confirm", "status"]) {
    expect(
      calls.some(({ url }) => {
        const { pathname, searchParams } = new URL(url);
        return (
          pathname.endsWith("/" + path) &&
          searchParams.get("modelId") === modelId &&
          searchParams.get("reasoningEffort") === "high"
        );
      }),
    ).toBe(true);
  }
});

it("revalidates pasted images when switching from a text model to a visual model", async () => {
  const { box, button, selectModel, requests, finish } = setup();
  server.use(
    api.get(
      `${base}/capabilities`,
      ({ response }) =>
        response(200).json({
          maxFiles: 5,
          maxSizeBytes: 1024,
          formats: [{ mimeType: "text/plain", extensions: [".txt"], processingMode: "text" }],
        }),
      { once: true },
    ),
    api.post(`${base}/{fileId}/confirm`, ({ response }) => response(200).json(animation)),
  );
  await screen.findByRole("button", { name: "添加附件" });
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File(["animation"], "motion.gif", { type: "image/gif" }));
  fireEvent.paste(box, { clipboardData });
  expect(screen.getByRole("button", { name: "移除 motion.gif" })).toBeDefined();
  expect(button.disabled).toBe(true);
  expect(requests).toHaveLength(0);
  selectModel(crypto.randomUUID());
  await finish(0);
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(requests).toHaveLength(1);
});

it("signs queued files and confirms uploads with the model active at request time", async () => {
  const { select, selectModel, requests, finish, button } = setup();
  const modelId = crypto.randomUUID();
  server.use(
    api.post(`${base}/status`, async ({ request, response }) => {
      const { attachmentIds } = await request.json();
      return response(200).json(attachmentIds.map((fileId) => ({ ...ready, fileId })));
    }),
  );
  await select("one.txt", "two.txt");
  await waitFor(() => expect(requests).toHaveLength(1));
  selectModel(modelId);
  await screen.findByRole("button", { name: "添加附件" });
  await finish(0);
  await finish(1);
  await waitFor(() => expect(button.disabled).toBe(false));
  const uploads = calls
    .map(({ url }) => new URL(url))
    .filter(
      ({ pathname }) => pathname.endsWith("/presign-upload") || pathname.endsWith("/confirm"),
    );
  expect(uploads.map(({ searchParams }) => searchParams.get("modelId"))).toEqual([
    null,
    modelId,
    modelId,
    modelId,
  ]);
  expect(requests).toHaveLength(2);
});

it("waits for an active upload before retrying an earlier confirmation", async () => {
  const { select, requests, finish, button } = setup();
  server.use(
    api.post(
      `${base}/{fileId}/confirm`,
      ({ response }) =>
        response(503).json({
          code: "SERVICE_UNAVAILABLE",
          message: "暂时无法确认",
        }),
      { once: true },
    ),
  );
  await select("one.txt", "two.txt");
  await finish(0);
  await waitFor(() => expect(requests).toHaveLength(2));
  fireEvent.click(screen.getByRole("button", { name: "重试确认 one.txt" }));
  await finish(1);
  await waitFor(() => expect(button.disabled).toBe(false));
  const confirmed = calls
    .map(({ url }) => new URL(url).pathname)
    .filter((path) => path.endsWith("/confirm"));
  expect(confirmed.map((path) => path.split("/").at(-2))).toEqual(["1", "2", "1"]);
  expect(requests).toHaveLength(2);
});

it("restores a confirmed file after a model rejects the status check", async () => {
  const { select, selectModel, requests, finish, button } = setup();
  server.use(
    api.post(`${base}/status`, ({ response, request }) =>
      new URL(request.url).searchParams.has("modelId")
        ? response(403).json({ code: "FORBIDDEN", message: "不允许切换模型" })
        : response(200).json([{ ...ready, fileId: 1 }]),
    ),
  );
  await select("one.txt");
  await finish(0);
  await waitFor(() => expect(button.disabled).toBe(false));
  selectModel(crypto.randomUUID());
  await waitFor(() => expect(calls.some(({ url }) => url.includes("/status?"))).toBe(true));
  await screen.findByText("不允许切换模型");
  expect(button.disabled).toBe(true);
  selectModel();
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(requests).toHaveLength(1);
  expect(calls.filter(({ url }) => new URL(url).pathname.endsWith("/status"))).toHaveLength(2);
});

it("does not restart model checks on unrelated upload progress", async () => {
  const { select, selectModel, requests, finish } = setup();
  const release = Promise.withResolvers<void>();
  let checks = 0;
  server.use(
    api.post(`${base}/status`, async ({ response }) => {
      checks++;
      await release.promise;
      return response(200).json([{ ...ready, fileId: 1 }]);
    }),
  );
  await select("one.txt", "two.txt");
  await finish(0);
  await waitFor(() => expect(requests).toHaveLength(2));
  selectModel(crypto.randomUUID());
  await waitFor(() => expect(checks).toBe(1));
  for (const loaded of [1, 2]) {
    await act(async () => {
      requests[1]!.upload.dispatchEvent(new ProgressEvent("progress", { loaded }));
    });
  }
  release.resolve();
  await waitFor(() => expect(screen.queryByText("正在检查…")).toBeNull());
  expect(checks).toBe(1);
});

it("cancels an in-flight PDF submission when the selected model changes", async () => {
  const { select, selectModel, finish, button, box, send } = setup();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ response }) => response(200).json(pdf(1, "pdfText"))),
    api.post(`${base}/status`, async ({ request, response }) => {
      if (new URL(request.url).searchParams.has("modelId"))
        return response(200).json([pdf(1, "pdfImages")]);
      started.resolve();
      await release.promise;
      return response(200).json([pdf(1, "pdfText")]);
    }),
  );
  await select("报价.pdf");
  await finish(0);
  await screen.findByText(/按页读取 PDF 文字/);
  fireEvent.click(button);
  await started.promise;
  selectModel(crypto.randomUUID());
  await screen.findByText(/第 2–4、6 页将按图片读取/);
  release.resolve();
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("核对报价");
  fireEvent.click(button);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
});

it("recovers a rejected scan when switching to a visual model without uploading again", async () => {
  const { select, selectModel, finish, button, box, requests, send } = setup();
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ response }) => response(200).json(pdf(1, "pdfImages"))),
    api.post(`${base}/status`, ({ request, response }) =>
      response(200).json([
        new URL(request.url).searchParams.has("modelId")
          ? pdf(1, "pdfImages")
          : { ...pdf(1, "pdfText"), canSend: false, reasonCode: "NO_TEXT_LAYER" },
      ]),
    ),
  );
  await select("扫描件.pdf");
  await finish(0);
  await screen.findByText(/第 2–4、6 页将按图片读取/);
  fireEvent.click(button);
  await screen.findByText(messages.shell.copilot.documentErrors.NO_TEXT_LAYER);
  expect(button.disabled).toBe(true);
  selectModel(crypto.randomUUID());
  await screen.findByText(/第 2–4、6 页将按图片读取/);
  expect(button.disabled).toBe(false);
  expect(requests).toHaveLength(1);
  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("核对报价");
});

it("shows the PDF path, missing page numbers and original disclosure before sending a stable attachment kind", async () => {
  const { select, finish, send, button } = setup();
  const statuses = [pdf(1, "pdfText"), pdf(2, "pdfFile"), pdf(3, "pdfImages")];
  const checks: unknown[] = [];
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ params, response }) =>
      response(200).json(statuses[Number(params.fileId) - 1]!),
    ),
    api.post(`${base}/status`, async ({ request, response }) => {
      checks.push(await request.json());
      return response(200).json(statuses);
    }),
  );
  await select("报价.pdf", "扫描件.pdf", "混合.pdf");
  await finish(0);
  await finish(1);
  await finish(2);
  await screen.findByText(/第 2–4、6 页将按图片读取/);
  expect(screen.getByText(/第 2–4、6 页没有文字/)).toBeDefined();
  expect(screen.getByText(/原件.*24 小时/)).toBeDefined();
  expect(screen.getAllByText(/共 7 页/)).toHaveLength(3);
  fireEvent.click(button);
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith("核对报价", [
      expect.objectContaining({ kind: "pdf", fileId: 1 }),
      expect.objectContaining({ kind: "pdf", fileId: 2 }),
      expect.objectContaining({ kind: "pdf", fileId: 3 }),
    ]),
  );
  expect(checks).toEqual([{ attachmentIds: [1, 2, 3] }]);
});

it("discloses a changed PDF transport before sending and retains both the question and selection", async () => {
  const { select, finish, send, button, box, requests } = setup();
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ response }) => response(200).json(pdf(1, "pdfText"))),
    api.post(`${base}/status`, ({ response }) => response(200).json([pdf(1, "pdfInline")])),
  );
  await select("报价.pdf");
  await finish(0);
  await screen.findByText(/按页读取 PDF 文字/);
  fireEvent.click(button);
  await screen.findByText(/PDF 处理方式已变更/);
  expect(screen.getByText(/模型将收到 PDF 原件/)).toBeDefined();
  expect(screen.queryByText(/第 2–4、6 页/)).toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("核对报价");
  send.mockResolvedValueOnce({ accepted: true, reconstruct: false });
  fireEvent.click(button);
  await waitFor(() => expect(box.value).toBe(""));
  expect(send).toHaveBeenCalledWith("核对报价", [
    expect.objectContaining({ fileId: 1, kind: "pdf" }),
  ]);
  expect(requests).toHaveLength(1);
});

it("blocks a failed or revoked PDF recheck without invalidating other attachments", async () => {
  const { select, finish, send, button, box } = setup();
  const checks: unknown[] = [];
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ params, response }) =>
      response(200).json(Number(params.fileId) === 1 ? pdf(1, "pdfText") : { ...ready, fileId: 2 }),
    ),
    api.post(`${base}/status`, async ({ response, request }) => {
      checks.push(await request.json());
      return checks.length === 1
        ? response(503).json({ code: "SERVICE_UNAVAILABLE", message: "暂时无法检查" })
        : response(200).json([{ fileId: 1, reasonCode: "UNAVAILABLE" }]);
    }),
  );
  await select("报价.pdf", "说明.txt");
  await finish(0);
  await finish(1);
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await screen.findByText("暂时无法检查");
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(button);
  const failed = await screen.findByText(messages.shell.copilot.attachmentUnavailable);
  expect(failed.closest("li")?.textContent).toContain("报价.pdf");
  expect(checks).toEqual([{ attachmentIds: [1] }, { attachmentIds: [1] }]);
  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("核对报价");
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "移除 报价.pdf" }));
  fireEvent.click(button);
  expect(send).toHaveBeenCalledWith("核对报价", [expect.objectContaining({ fileId: 2 })]);
});

it("retains order when a PDF changes transport and a second PDF loses access in the same check", async () => {
  const { select, finish, send, button, box } = setup();
  server.use(
    api.post(`${base}/{fileId}/confirm`, ({ params, response }) => {
      const id = Number(params.fileId);
      return response(200).json(id === 2 ? { ...ready, fileId: id } : pdf(id, "pdfText"));
    }),
    api.post(`${base}/status`, async ({ request, response }) => {
      const { attachmentIds } = await request.json();
      return response(200).json(
        attachmentIds.map((fileId) =>
          fileId === 3 ? { fileId, reasonCode: "UNAVAILABLE" as const } : pdf(fileId, "pdfInline"),
        ),
      );
    }),
  );
  await select("第一份.pdf", "说明.txt", "第二份.pdf");
  for (const index of [0, 1, 2]) await finish(index);
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await screen.findByText(/PDF 处理方式已变更/);
  expect(screen.getByText(/模型将收到 PDF 原件/)).toBeDefined();
  expect(
    screen.getByText(messages.shell.copilot.attachmentUnavailable).closest("li")?.textContent,
  ).toContain("第二份.pdf");
  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("核对报价");
  fireEvent.click(screen.getByRole("button", { name: "移除 第二份.pdf" }));
  send.mockResolvedValueOnce({ accepted: true, reconstruct: false });
  fireEvent.click(button);
  await waitFor(() => expect(box.value).toBe(""));
  expect(send).toHaveBeenCalledExactlyOnceWith("核对报价", [
    expect.objectContaining({ fileId: 1, kind: "pdf" }),
    expect.objectContaining({ fileId: 2, kind: "text" }),
  ]);
});

it("keeps the attachment trigger mounted and disabled while refetching capabilities for a new reasoning effort, without leaking across threads", async () => {
  const modelId = crypto.randomUUID();
  const nextCapabilities = Promise.withResolvers<void>();
  const otherThreadCapabilities = Promise.withResolvers<void>();
  server.use(
    api.get(`${base}/capabilities`, async ({ params, request, response }) => {
      const url = new URL(request.url);
      if (params.threadId === "other") {
        await otherThreadCapabilities.promise;
      } else if (url.searchParams.get("reasoningEffort") === "high") {
        await nextCapabilities.promise;
      }
      return response(200).json({
        maxFiles: 5,
        maxSizeBytes: 1024,
        formats: [{ mimeType: "text/plain", extensions: [".txt"], processingMode: "text" }],
      });
    }),
  );
  const client = new QueryClient();
  const renderComposer = (threadId: string, reasoningEffort: "low" | "high") => (
    <QueryClientProvider client={client}>
      <AuthzProvider
        initialAuthz={{
          userId: "alice",
          deptId: 1,
          deptPath: "1",
          deptName: "研发",
          isSuperAdmin: false,
          permissions: [...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS],
          dataScopes: [],
          roleCodes: ["staff"],
        }}
      >
        <IntlProvider locale="zh-CN" messages={messages} timeZone="Asia/Shanghai">
          <AgentAttachmentComposer
            agentId="copilot"
            threadId={threadId}
            modelOverride={{ modelId, reasoningEffort }}
            onSend={vi.fn()}
            onSendAttachments={vi.fn()}
            loading={false}
            streaming={false}
            onStop={vi.fn()}
            labels={{ message: "消息", send: "发送", stop: "停止" }}
          />
        </IntlProvider>
      </AuthzProvider>
    </QueryClientProvider>
  );
  const view = render(renderComposer("existing", "low"));
  const initialTrigger = await screen.findByRole<HTMLButtonElement>("button", { name: "添加附件" });
  expect(initialTrigger.disabled).toBe(false);

  view.rerender(renderComposer("existing", "high"));
  const pendingTrigger = screen.getByRole<HTMLButtonElement>("button", { name: "添加附件" });
  expect(pendingTrigger).toBe(initialTrigger);
  expect(pendingTrigger.disabled).toBe(true);

  await act(async () => {
    nextCapabilities.resolve();
  });
  await waitFor(() => expect(pendingTrigger.disabled).toBe(false));

  view.rerender(renderComposer("other", "low"));
  expect(screen.queryByRole("button", { name: "添加附件" })).toBeNull();

  await act(async () => {
    otherThreadCapabilities.resolve();
  });
  const otherTrigger = await screen.findByRole<HTMLButtonElement>("button", { name: "添加附件" });
  expect(otherTrigger.disabled).toBe(false);
});
