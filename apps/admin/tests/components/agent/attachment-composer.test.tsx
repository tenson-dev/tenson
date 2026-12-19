// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AttachmentReceipt } from "@workspace/agent/client";
import {
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  PERMISSIONS,
  type MessageAttachment,
} from "@workspace/shared";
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
  processingMode: "text",
  canSend: true,
  reasonCode: null,
} as const;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return bindTestRegionalPreferences();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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
    agentAttachmentCapabilities(),
    api.post(`${base}/presign-upload`, ({ response }) =>
      response(201).json(presignedUpload(++sequence)),
    ),
    api.post(`${base}/{fileId}/confirm`, ({ params, response }) =>
      response(200).json({ ...ready, fileId: Number(params.fileId) }),
    ),
  );
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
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
            onSend={plain}
            onSendAttachments={send}
            loading={false}
            streaming={false}
            onStop={vi.fn()}
            labels={{ message: "消息", send: "发送", stop: "停止" }}
          />
        </IntlProvider>
      </AuthzProvider>
    </QueryClientProvider>,
  );
  const box = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.change(box, { target: { value: "核对报价" } });
  async function select(...names: string[]) {
    await screen.findByRole("button", { name: "上传本地文件" });
    const input = view.container.querySelector("input[type=file]")!;
    fireEvent.change(input, {
      target: { files: names.map((name) => new File(["text"], name, { type: "text/plain" })) },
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

it("leaves plain text usable without upload Permission", () => {
  const { plain, button } = setup([PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
  expect(screen.queryByRole("button", { name: "上传本地文件" })).toBeNull();
  fireEvent.click(button);
  expect(plain).toHaveBeenCalledWith("核对报价");
  expect(calls).toHaveLength(0);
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
  await select("other.pdf");
  expect(screen.getByRole("alert").textContent).toContain("other.pdf");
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
