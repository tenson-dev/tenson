import {
  Cancel01Icon,
  Loading03Icon,
  Mic01Icon,
  RefreshIcon,
  StopIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  errorResponseSchema,
  normalizeVoiceDictationMime,
  PERMISSIONS,
  VOICE_DICTATION_MAX_BYTES,
  VOICE_DICTATION_MAX_DURATION_SECONDS,
  type VoiceDictationMimeType,
} from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";

import { formatResponseErrorMessage } from "../../../lib/api/api-error";
import { apiFetchClient } from "../../../lib/api/client";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { useAdminFormat } from "../../../lib/i18n/format";
import { useAgentCapabilitiesQuery } from "../shared/capabilities";

const PREFERRED_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
] as const;

const MIME_EXTENSIONS: Record<VoiceDictationMimeType, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};

type DictationPhase = "idle" | "recording" | "transcribing";

interface RecordedAudio {
  file: File;
  durationSeconds: number;
}

interface DictationError {
  message: string;
  canRetry: boolean;
}

const subscribeNoop = () => () => {};

export function isVoiceDictationSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

export function useVoiceDictationSupported(): boolean {
  return useSyncExternalStore(subscribeNoop, isVoiceDictationSupported, () => false);
}

export function appendDictationText(current: string, transcribed: string): string {
  const next = transcribed.trim();
  if (!next) return current;
  if (!current.trim()) return next;
  return `${current}${/\s$/.test(current) ? "" : " "}${next}`;
}

function selectRecordingMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  return PREFERRED_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

function stopStreamTracks(stream: MediaStream | null) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

function formatClock(totalSeconds: number): string {
  const whole = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(whole / 60);
  const seconds = whole % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function resolveGetUserMediaError(
  error: unknown,
  t: ReturnType<typeof useTranslations<"shell.copilot.voice">>,
): string {
  const name =
    error && typeof error === "object" && "name" in error && typeof error.name === "string"
      ? error.name
      : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return t("permissionDenied");
  }
  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    name === "NotReadableError" ||
    name === "TrackStartError"
  ) {
    return t("deviceUnavailable");
  }
  return t("recordFailed");
}

export function useVoiceDictation({
  agentId,
  onTranscribed,
}: {
  agentId: string;
  onTranscribed: (text: string) => void;
}) {
  const t = useTranslations("shell.copilot.voice");
  const { formatBytes, formatDuration } = useAdminFormat();
  const queryClient = useQueryClient();
  const canChat = useHasPermission([PERMISSIONS.AGENT_CHAT]);
  const browserSupported = useVoiceDictationSupported();
  const capabilities = useAgentCapabilitiesQuery({
    agentId,
    enabled: browserSupported && canChat,
    staleTime: 60_000,
  });
  const available = browserSupported && canChat && capabilities.data?.transcriptionEnabled === true;

  const [phase, setPhase] = useState<DictationPhase>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState<DictationError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const startingRef = useRef(false);
  const cancelledRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedAtRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastRecordingRef = useRef<RecordedAudio | null>(null);
  const onTranscribedRef = useRef(onTranscribed);
  useEffect(() => {
    onTranscribedRef.current = onTranscribed;
  }, [onTranscribed]);

  const clearTimers = () => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (autoStopRef.current !== null) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
  };

  const releaseMedia = () => {
    clearTimers();
    const stream = streamRef.current;
    streamRef.current = null;
    stopStreamTracks(stream);
    recorderRef.current = null;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      startingRef.current = false;
      cancelledRef.current = true;
      clearTimers();
      abortRef.current?.abort();
      abortRef.current = null;
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        if (recorder.state !== "inactive") {
          try {
            recorder.stop();
          } catch {
            // Stream tracks are stopped below regardless.
          }
        }
      }
      const stream = streamRef.current;
      streamRef.current = null;
      stopStreamTracks(stream);
    };
  }, []);

  async function submitTranscription(recording: RecordedAudio) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    lastRecordingRef.current = recording;
    setError(null);
    setPhase("transcribing");

    try {
      const {
        data,
        error: apiError,
        response,
      } = await apiFetchClient.POST("/api/agents/transcribe", {
        params: { query: { agentId } },
        // The generated binary field is typed as string; bodySerializer writes the real File.
        body: {
          audio: recording.file.name,
          durationSeconds: String(recording.durationSeconds),
        },
        bodySerializer(body) {
          const form = new FormData();
          form.set("audio", recording.file, body.audio);
          if (body.durationSeconds) form.set("durationSeconds", body.durationSeconds);
          return form;
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted || !mountedRef.current || cancelledRef.current) return;

      if (!response.ok || !data) {
        const parsed = errorResponseSchema.safeParse(apiError);
        const messageKey = parsed.success ? parsed.data.messageKey : undefined;
        if (response.status === 503 && messageKey === "errors.attachmentTranscriptionMissing") {
          lastRecordingRef.current = null;
          setError({ message: t("unavailable"), canRetry: false });
          void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.agentCapabilities);
        } else if (response.status === 402) {
          setError({
            message: formatResponseErrorMessage(response.status, apiError, t("quotaExceeded")),
            canRetry: false,
          });
        } else if (response.status === 429) {
          setError({ message: t("rateLimited"), canRetry: true });
        } else {
          setError({
            message: formatResponseErrorMessage(response.status, apiError, t("transcribeFailed")),
            canRetry: true,
          });
        }
        setPhase("idle");
        return;
      }

      const text = data.text.trim();
      lastRecordingRef.current = null;
      setPhase("idle");
      setElapsedSeconds(0);
      if (!text) {
        setError({ message: t("emptyResult"), canRetry: false });
        return;
      }
      onTranscribedRef.current(text);
    } catch (caught) {
      if (!mountedRef.current || cancelledRef.current) return;
      if (caught instanceof DOMException && caught.name === "AbortError") {
        setPhase("idle");
        return;
      }
      setError({ message: t("networkError"), canRetry: true });
      setPhase("idle");
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function stopAndTranscribe(reachedLimit = false) {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") return;
    cancelledRef.current = false;
    clearTimers();
    if (reachedLimit) {
      setNotice(
        t("maxDurationReached", {
          duration: formatDuration(VOICE_DICTATION_MAX_DURATION_SECONDS, false),
        }),
      );
    }
    try {
      recorder.stop();
    } catch {
      releaseMedia();
      if (mountedRef.current) {
        setPhase("idle");
        setError({ message: t("recordFailed"), canRetry: false });
      }
    }
  }

  async function startRecording() {
    if (!available || phase !== "idle" || startingRef.current) return;
    startingRef.current = true;
    setError(null);
    setNotice(null);
    lastRecordingRef.current = null;
    cancelledRef.current = false;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (caught) {
      startingRef.current = false;
      if (!mountedRef.current) return;
      setError({ message: resolveGetUserMediaError(caught, t), canRetry: false });
      return;
    }

    if (!mountedRef.current || cancelledRef.current) {
      startingRef.current = false;
      stopStreamTracks(stream);
      return;
    }

    streamRef.current = stream;
    chunksRef.current = [];
    const preferredMime = selectRecordingMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch {
      startingRef.current = false;
      releaseMedia();
      setError({ message: t("recordFailed"), canRetry: false });
      return;
    }

    recorderRef.current = recorder;
    startedAtRef.current = Date.now();
    setElapsedSeconds(0);

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onerror = () => {
      releaseMedia();
      if (!mountedRef.current || cancelledRef.current) return;
      setPhase("idle");
      setElapsedSeconds(0);
      setError({ message: t("recordFailed"), canRetry: false });
    };

    recorder.onstop = () => {
      const elapsed = Math.min(
        VOICE_DICTATION_MAX_DURATION_SECONDS,
        Math.max(0.1, (Date.now() - startedAtRef.current) / 1000),
      );
      const chunks = chunksRef.current;
      chunksRef.current = [];
      releaseMedia();

      if (!mountedRef.current || cancelledRef.current) {
        if (mountedRef.current) {
          setPhase("idle");
          setElapsedSeconds(0);
        }
        return;
      }

      const rawMime = recorder.mimeType || preferredMime || chunks[0]?.type || "audio/webm";
      const normalizedMime = normalizeVoiceDictationMime(rawMime) ?? "audio/webm";
      const blob = new Blob(chunks, { type: normalizedMime });
      if (blob.size === 0) {
        setPhase("idle");
        setElapsedSeconds(0);
        setError({ message: t("empty"), canRetry: false });
        return;
      }
      if (blob.size > VOICE_DICTATION_MAX_BYTES) {
        setPhase("idle");
        setElapsedSeconds(0);
        setError({
          message: t("tooLarge", { size: formatBytes(VOICE_DICTATION_MAX_BYTES) }),
          canRetry: false,
        });
        return;
      }

      const file = new File([blob], `dictation.${MIME_EXTENSIONS[normalizedMime]}`, {
        type: normalizedMime,
      });
      void submitTranscription({ file, durationSeconds: Number(elapsed.toFixed(1)) });
    };

    try {
      recorder.start();
    } catch {
      startingRef.current = false;
      releaseMedia();
      setError({ message: t("recordFailed"), canRetry: false });
      return;
    }

    startingRef.current = false;
    setPhase("recording");
    timerRef.current = setInterval(() => {
      if (!mountedRef.current) return;
      const seconds = Math.min(
        VOICE_DICTATION_MAX_DURATION_SECONDS,
        Math.floor((Date.now() - startedAtRef.current) / 1000),
      );
      setElapsedSeconds(seconds);
    }, 500);
    autoStopRef.current = setTimeout(() => {
      stopAndTranscribe(true);
    }, VOICE_DICTATION_MAX_DURATION_SECONDS * 1000);
  }

  function cancelRecording() {
    startingRef.current = false;
    cancelledRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    lastRecordingRef.current = null;
    chunksRef.current = [];
    const recorder = recorderRef.current;
    clearTimers();
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Tracks are released immediately below.
      }
    }
    releaseMedia();
    setPhase("idle");
    setElapsedSeconds(0);
    setError(null);
    setNotice(null);
  }

  function retryTranscription() {
    const last = lastRecordingRef.current;
    if (!last || phase !== "idle") return;
    void submitTranscription(last);
  }

  function dismissFeedback() {
    setError(null);
    setNotice(null);
  }

  return {
    available,
    phase,
    busy: phase !== "idle",
    elapsedSeconds,
    error,
    notice,
    canRetry: Boolean(error?.canRetry),
    startRecording,
    stopAndTranscribe: () => stopAndTranscribe(false),
    cancelRecording,
    retryTranscription,
    dismissFeedback,
  };
}

export type VoiceDictationController = ReturnType<typeof useVoiceDictation>;

export function VoiceDictationButton({
  dictation,
  disabled,
}: {
  dictation: VoiceDictationController;
  disabled?: boolean;
}) {
  const t = useTranslations("shell.copilot.voice");
  if (!dictation.available) return null;

  if (dictation.phase === "recording") {
    return (
      <div className="flex items-center gap-1">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="rounded-full text-muted-foreground"
          aria-label={t("cancel")}
          title={t("cancel")}
          onClick={dictation.cancelRecording}
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-4"
            icon={Cancel01Icon}
            strokeWidth={2}
          />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="destructive"
          className="rounded-full"
          aria-label={t("stopAndTranscribe")}
          title={t("stopAndTranscribe")}
          onClick={dictation.stopAndTranscribe}
        >
          <HugeiconsIcon aria-hidden="true" className="size-4" icon={StopIcon} strokeWidth={2} />
        </Button>
      </div>
    );
  }

  if (dictation.phase === "transcribing") {
    return (
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="rounded-full"
        disabled
        aria-label={t("transcribing")}
        title={t("transcribing")}
      >
        <HugeiconsIcon
          aria-hidden="true"
          className="size-4 animate-spin"
          icon={Loading03Icon}
          strokeWidth={2}
        />
      </Button>
    );
  }

  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      className="rounded-full"
      disabled={disabled}
      aria-label={t("start")}
      title={t("start")}
      onClick={() => void dictation.startRecording()}
    >
      <HugeiconsIcon aria-hidden="true" className="size-4.5" icon={Mic01Icon} strokeWidth={2} />
    </Button>
  );
}

export function VoiceDictationStatus({ dictation }: { dictation: VoiceDictationController }) {
  const t = useTranslations("shell.copilot.voice");

  if (dictation.phase === "recording") {
    return (
      <output className="flex w-full items-center justify-between gap-2 px-3 pt-2 text-xs text-foreground">
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-destructive" />
          <span>{t("recording")}</span>
        </span>
        <span className="text-muted-foreground tabular-nums">
          {formatClock(dictation.elapsedSeconds)} /{" "}
          {formatClock(VOICE_DICTATION_MAX_DURATION_SECONDS)}
        </span>
      </output>
    );
  }

  if (dictation.phase === "transcribing") {
    return (
      <output className="flex w-full items-center gap-2 px-3 pt-2 text-xs text-muted-foreground">
        <HugeiconsIcon
          aria-hidden="true"
          className="size-3.5 animate-spin"
          icon={Loading03Icon}
          strokeWidth={2}
        />
        <span>{t("transcribing")}</span>
      </output>
    );
  }

  if (dictation.error) {
    return (
      <div
        role="alert"
        className="flex w-full flex-wrap items-center justify-between gap-2 px-3 pt-2 text-xs text-destructive"
      >
        <span className="min-w-0 flex-1 wrap-anywhere">{dictation.error.message}</span>
        <div className="flex shrink-0 items-center gap-1">
          {dictation.canRetry && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={dictation.retryTranscription}
            >
              <HugeiconsIcon aria-hidden="true" className="size-3" icon={RefreshIcon} />
              {t("retry")}
            </Button>
          )}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("dismiss")}
            onClick={dictation.dismissFeedback}
          >
            <HugeiconsIcon aria-hidden="true" className="size-3" icon={Cancel01Icon} />
          </Button>
        </div>
      </div>
    );
  }

  if (dictation.notice) {
    return (
      <output className="flex w-full items-center justify-between gap-2 px-3 pt-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 wrap-anywhere">{dictation.notice}</span>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t("dismiss")}
          onClick={dictation.dismissFeedback}
        >
          <HugeiconsIcon aria-hidden="true" className="size-3" icon={Cancel01Icon} />
        </Button>
      </output>
    );
  }

  return null;
}
