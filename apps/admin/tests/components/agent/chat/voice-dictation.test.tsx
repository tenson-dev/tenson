// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS, VOICE_DICTATION_MAX_DURATION_SECONDS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAttachmentComposer } from "@/components/agent/attachments/attachment-composer";
import messages from "@/i18n/messages/zh-CN";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../../support/api-server"));

const voiceLabels = messages.shell.copilot.voice;

interface FakeTrack {
  stop: ReturnType<typeof vi.fn>;
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = vi.fn((type: string) => type === "audio/webm;codecs=opus");
  static nextChunks: Blob[] = [new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" })];
  static nextError: Event | null = null;

  state: RecordingState = "inactive";
  mimeType: string;
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly stream: MediaStream;

  constructor(stream: MediaStream, options?: MediaRecorderOptions) {
    this.stream = stream;
    this.mimeType = options?.mimeType ?? "audio/webm;codecs=opus";
    FakeMediaRecorder.instances.push(this);
  }

  start() {
    this.state = "recording";
  }

  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    if (FakeMediaRecorder.nextError) {
      const err = FakeMediaRecorder.nextError;
      FakeMediaRecorder.nextError = null;
      this.onerror?.(err);
      return;
    }
    const chunks = FakeMediaRecorder.nextChunks;
    for (const data of chunks) {
      this.ondataavailable?.({ data } as BlobEvent);
    }
    this.onstop?.();
  }
}

function createFakeStream(): { stream: MediaStream; tracks: FakeTrack[] } {
  const tracks: FakeTrack[] = [{ stop: vi.fn() }, { stop: vi.fn() }];
  return {
    stream: {
      getTracks: () => tracks as unknown as MediaStreamTrack[],
    } as MediaStream,
    tracks,
  };
}

function mockAgentCapabilities(transcriptionEnabled: boolean) {
  server.use(
    api.get("/api/agents/{agentId}/capabilities", ({ response }) =>
      response(200).json({
        chatReady: true,
        allowSessionModelOverride: false,
        defaultChat: null,
        models: [],
        memoryEnabled: false,
        transcriptionEnabled,
      }),
    ),
  );
}

function installBrowserAudioMock(
  getUserMediaImpl?: (constraints: MediaStreamConstraints) => Promise<MediaStream>,
) {
  const { stream, tracks } = createFakeStream();
  const getUserMedia = vi.fn(getUserMediaImpl ?? (async () => stream));
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  return { stream, tracks, getUserMedia };
}

function renderComposer(
  permissions: AuthzMe["permissions"] = [PERMISSIONS.AGENT_CHAT],
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const onSend = vi.fn(async () => ({ accepted: true, clearSkill: true }));
  const onSendAttachments = vi.fn(async () => ({ accepted: true as const, reconstruct: false }));
  const tree = (
    <QueryClientProvider client={queryClient}>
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
            threadId="thread-1"
            onSend={onSend}
            onSendAttachments={onSendAttachments}
            loading={false}
            streaming={false}
            onStop={vi.fn()}
            labels={{ message: "消息", send: "发送", stop: "停止" }}
          />
        </IntlProvider>
      </AuthzProvider>
    </QueryClientProvider>
  );
  const view = render(tree);
  return { ...view, onSend, onSendAttachments, queryClient, tree };
}

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  FakeMediaRecorder.instances = [];
  FakeMediaRecorder.nextChunks = [new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" })];
  FakeMediaRecorder.nextError = null;
  return bindTestRegionalPreferences();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalMediaDevices) {
    Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
  } else {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});

describe("Agent voice dictation", () => {
  it("hides the microphone button safely during SSR and when MediaRecorder is unavailable", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("MediaRecorder", undefined);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <AuthzProvider
          initialAuthz={{
            userId: "alice",
            deptId: 1,
            deptPath: "1",
            deptName: "研发",
            isSuperAdmin: false,
            permissions: [PERMISSIONS.AGENT_CHAT],
            dataScopes: [],
            roleCodes: ["staff"],
          }}
        >
          <IntlProvider locale="zh-CN" messages={messages} timeZone="Asia/Shanghai">
            <AgentAttachmentComposer
              agentId="copilot"
              threadId="thread-1"
              onSend={vi.fn()}
              onSendAttachments={vi.fn(async () => ({ accepted: true, reconstruct: false }))}
              loading={false}
              streaming={false}
              onStop={vi.fn()}
              labels={{ message: "消息", send: "发送", stop: "停止" }}
            />
          </IntlProvider>
        </AuthzProvider>
      </QueryClientProvider>,
    );
    expect(markup).not.toContain(voiceLabels.start);

    renderComposer();
    expect(screen.queryByRole("button", { name: voiceLabels.start })).toBeNull();
    expect(calls.some((req) => req.url.includes("/capabilities"))).toBe(false);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("hides the microphone button when transcriptionEnabled is false", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    installBrowserAudioMock();
    mockAgentCapabilities(false);

    renderComposer();
    await waitFor(() =>
      expect(calls.some((req) => req.url.endsWith("/api/agents/copilot/capabilities"))).toBe(true),
    );
    expect(screen.queryByRole("button", { name: voiceLabels.start })).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("records audio, submits multipart transcription, appends to existing draft, and keeps textarea focused", async () => {
    const { tracks, getUserMedia } = installBrowserAudioMock();
    mockAgentCapabilities(true);
    let capturedForm: FormData | null = null;
    server.use(
      api.post("/api/agents/transcribe", async ({ request, response }) => {
        capturedForm = await request.formData();
        return response(200).json({ text: "帮我查询停用用户" });
      }),
    );

    renderComposer();
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(box, { target: { value: "请先说明范围" } });

    const mic = await screen.findByRole("button", { name: voiceLabels.start });
    await act(async () => {
      fireEvent.click(mic);
    });

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(await screen.findByText(voiceLabels.recording)).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "发送" }).disabled).toBe(true);

    const stopBtn = screen.getByRole("button", { name: voiceLabels.stopAndTranscribe });
    await act(async () => {
      fireEvent.click(stopBtn);
    });

    await waitFor(() => {
      expect(box.value).toBe("请先说明范围 帮我查询停用用户");
    });
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe(box.value.length);
    expect(box.selectionEnd).toBe(box.value.length);
    for (const track of tracks) {
      expect(track.stop).toHaveBeenCalledOnce();
    }
    expect(capturedForm).not.toBeNull();
    const audio = capturedForm!.get("audio");
    expect(audio).toBeInstanceOf(File);
    expect((audio as File).type).toBe("audio/webm");
    const duration = capturedForm!.get("durationSeconds");
    expect(duration).toMatch(/\S/u);
    expect(Number.isFinite(Number(duration))).toBe(true);
    expect(Number(duration)).toBeGreaterThanOrEqual(0);
  });

  it("cancels recording, stops all MediaStream tracks, and does not call transcribe", async () => {
    const { tracks } = installBrowserAudioMock();
    mockAgentCapabilities(true);
    const transcribeHit = vi.fn();
    server.use(
      api.post("/api/agents/transcribe", ({ response }) => {
        transcribeHit();
        return response(200).json({ text: "不应插入" });
      }),
    );

    renderComposer();
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(box, { target: { value: "已有草稿" } });

    fireEvent.click(await screen.findByRole("button", { name: voiceLabels.start }));
    const cancelBtn = await screen.findByRole("button", { name: voiceLabels.cancel });
    fireEvent.click(cancelBtn);

    expect(screen.queryByText(voiceLabels.recording)).toBeNull();
    expect(box.value).toBe("已有草稿");
    expect(transcribeHit).not.toHaveBeenCalled();
    for (const track of tracks) {
      expect(track.stop).toHaveBeenCalled();
    }
  });

  it("shows localized feedback for permission denied and missing microphone device", async () => {
    const { getUserMedia } = installBrowserAudioMock(async () => {
      throw new DOMException("Permission denied", "NotAllowedError");
    });
    mockAgentCapabilities(true);

    renderComposer();
    fireEvent.click(await screen.findByRole("button", { name: voiceLabels.start }));
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain(voiceLabels.permissionDenied);

    getUserMedia.mockRejectedValueOnce(new DOMException("No device", "NotFoundError"));
    fireEvent.click(screen.getByRole("button", { name: voiceLabels.start }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(voiceLabels.deviceUnavailable);
    });
  });

  it("auto-stops recording at max duration and submits for transcription with a notice", async () => {
    const { tracks } = installBrowserAudioMock();
    mockAgentCapabilities(true);
    server.use(
      api.post("/api/agents/transcribe", ({ response }) =>
        response(200).json({ text: "超时自动停止转写结果" }),
      ),
    );

    renderComposer();
    const mic = await screen.findByRole("button", { name: voiceLabels.start });

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(mic);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(voiceLabels.recording)).toBeDefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VOICE_DICTATION_MAX_DURATION_SECONDS * 1000);
    });
    vi.useRealTimers();

    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    await waitFor(() => expect(box.value).toBe("超时自动停止转写结果"));
    expect(screen.getByRole("status").textContent).toContain("已自动停止");
    for (const track of tracks) {
      expect(track.stop).toHaveBeenCalled();
    }
  });

  it("shows localized error on server failure and retries without re-recording", async () => {
    const { getUserMedia } = installBrowserAudioMock();
    mockAgentCapabilities(true);
    let attempt = 0;
    server.use(
      api.post("/api/agents/transcribe", ({ response }) => {
        attempt += 1;
        if (attempt === 1) {
          return response(503).json({
            code: "SERVICE_UNAVAILABLE",
            message: "语音转写失败，请稍后重试。",
            messageKey: "errors.voiceDictationFailed",
            requestId: "req-1",
          });
        }
        return response(200).json({ text: "重试成功文本" });
      }),
    );

    renderComposer();
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(box, { target: { value: "前缀" } });

    fireEvent.click(await screen.findByRole("button", { name: voiceLabels.start }));
    fireEvent.click(await screen.findByRole("button", { name: voiceLabels.stopAndTranscribe }));

    const retryBtn = await screen.findByRole("button", { name: voiceLabels.retry });
    expect(box.value).toBe("前缀");
    expect(getUserMedia).toHaveBeenCalledOnce();

    fireEvent.click(retryBtn);
    await waitFor(() => expect(box.value).toBe("前缀 重试成功文本"));
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(attempt).toBe(2);
  });

  it("stops all MediaStream tracks when unmounted during recording or pending permission", async () => {
    const { tracks } = installBrowserAudioMock();
    mockAgentCapabilities(true);

    const first = renderComposer();
    fireEvent.click(await screen.findByRole("button", { name: voiceLabels.start }));
    await screen.findByText(voiceLabels.recording);
    first.unmount();
    for (const track of tracks) {
      expect(track.stop).toHaveBeenCalled();
    }

    const deferred = Promise.withResolvers<MediaStream>();
    const late = createFakeStream();
    installBrowserAudioMock(() => deferred.promise);
    mockAgentCapabilities(true);

    const second = renderComposer();
    fireEvent.click(await screen.findByRole("button", { name: voiceLabels.start }));
    second.unmount();
    await act(async () => {
      deferred.resolve(late.stream);
      await deferred.promise;
    });
    for (const track of late.tracks) {
      expect(track.stop).toHaveBeenCalled();
    }
  });

  it("ignores duplicate microphone clicks while permission prompt is pending and handles network errors with retry", async () => {
    const deferred = Promise.withResolvers<MediaStream>();
    const pending = createFakeStream();
    const { getUserMedia } = installBrowserAudioMock(() => deferred.promise);
    mockAgentCapabilities(true);

    let attempt = 0;
    server.use(
      api.post("/api/agents/transcribe", ({ response }) => {
        attempt += 1;
        if (attempt === 1) {
          return Response.error();
        }
        return response(200).json({ text: "网络恢复后转写" });
      }),
    );

    renderComposer();
    const mic = await screen.findByRole("button", { name: voiceLabels.start });
    fireEvent.click(mic);
    fireEvent.click(mic);
    expect(getUserMedia).toHaveBeenCalledOnce();

    await act(async () => {
      deferred.resolve(pending.stream);
      await deferred.promise;
    });
    expect(await screen.findByText(voiceLabels.recording)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: voiceLabels.stopAndTranscribe }));
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain(voiceLabels.networkError);

    fireEvent.click(screen.getByRole("button", { name: voiceLabels.retry }));
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    await waitFor(() => expect(box.value).toBe("网络恢复后转写"));
    expect(attempt).toBe(2);
  });
});
