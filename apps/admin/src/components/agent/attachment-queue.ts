import type { AttachmentReceipt } from "@tenson/agent/client";
import type { ApiComponents, ApiPaths } from "@tenson/api-client";
import {
  extractFileExtension,
  AGENT_ATTACHMENT_MIME_EXTENSIONS,
  agentAudioContainer,
  type AgentSkillRef,
  type InvalidAttachment,
  type MessageAttachment,
  validateUploadFileMeta,
} from "@tenson/shared";
import { useEffect, useEffectEvent, useRef, useState, useCallback } from "react";
import { useTranslations } from "use-intl";

import { apiFetchClient } from "../../lib/api";
import { ApiHttpError, formatApiErrorMessage } from "../../lib/api-error";
import { type DirectUploadProgress, progressUploadTransport } from "../../lib/file-transfer";
import { useAdminFormat } from "../../lib/format";

type Capabilities = ApiComponents["schemas"]["AgentAttachmentCapabilities"];
type Availability = ApiComponents["schemas"]["AgentAttachmentStatus"];

type Candidate = ApiComponents["schemas"]["FileCandidate"];

function retryableRequest(error: unknown) {
  return !(error instanceof ApiHttpError) || error.statusCode === 429 || error.statusCode >= 500;
}

interface DraftState {
  key: string;
  progress: DirectUploadProgress | "queued" | "checking";
  status?: Availability;
  checkedModel?: string;
  error?: string;
  retryable?: boolean;
  confirmationId?: number;
}

type LocalDraft = DraftState & { file: File; candidate?: never };
type PickedDraft = DraftState & { candidate: Candidate; file?: never };
export type AgentDraft = LocalDraft | PickedDraft;

export function draftFile({ candidate, file }: AgentDraft) {
  return candidate
    ? { name: candidate.originalName, type: candidate.mimeType, size: candidate.sizeBytes }
    : file;
}

type Target =
  ApiPaths["/api/agents/{agentId}/threads/{threadId}/attachments/capabilities"]["get"]["parameters"];
export type AttachmentModelQuery = Target["query"];

function inspecting(result: Availability) {
  return (
    result.reasonCode === "PROBE_PENDING" &&
    (result.probeStatus === "pending" || result.probeStatus === "running")
  );
}

async function readStatus(target: Target, attachmentIds: number[], signal: AbortSignal) {
  const result = await apiFetchClient.POST(
    "/api/agents/{agentId}/threads/{threadId}/attachments/status",
    { params: target, body: { attachmentIds }, signal },
  );
  if (!result.data) throw ApiHttpError.fromPayload(result.response, result.error);
  return result.data;
}

async function checkSelection(target: Target, attachmentIds: number[], signal: AbortSignal) {
  const options = {
    params: target,
    body: { attachmentIds },
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  };
  const result = await apiFetchClient.POST(
    "/api/agents/{agentId}/threads/{threadId}/attachments/candidates/check",
    options,
  );
  if (!result.data) throw ApiHttpError.fromPayload(result.response, result.error);
  const statuses = new Map(result.data.map((item) => [item.fileId, item]));
  while (true) {
    const pending = Array.from(statuses.values()).flatMap((item) =>
      "canSend" in item && inspecting(item) ? [item.fileId] : [],
    );
    if (!pending.length) return statuses;
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    options.signal.throwIfAborted();
    const page = await readStatus(target, pending, options.signal);
    for (const item of page) statuses.set(item.fileId, item);
  }
}

export interface ComposerSendOptions {
  skillName?: AgentSkillRef;
}

export type SendAttachments = (
  text: string,
  files: MessageAttachment[],
  options?: ComposerSendOptions,
) => Promise<AttachmentReceipt>;

export function useAgentAttachmentQueue(
  target: Target,
  onSendAttachments: SendAttachments,
  limits?: Capabilities,
) {
  const t = useTranslations();
  const { formatBytes } = useAdminFormat();
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [drafts, setDrafts] = useState<AgentDraft[]>([]);
  const [rejection, setRejection] = useState<string>();
  const pending = useRef(new Map<string, AbortController>());
  const queue = useRef(Promise.resolve());
  const { agentId, threadId } = target.path;
  const { modelId, reasoningEffort } = target.query ?? {};
  const checkedModel = JSON.stringify([modelId, reasoningEffort]);

  useEffect(() => {
    const requests = pending.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, []);

  function schedule(draft: LocalDraft) {
    const controller = new AbortController();
    const { signal } = controller;
    const { key, file } = draft;
    pending.current.set(key, controller);

    function update(patch: Partial<DraftState>) {
      if (signal.aborted) return;
      setDrafts((items) => items.map((item) => (item.key === key ? { ...item, ...patch } : item)));
    }

    async function upload() {
      if (signal.aborted) return;
      let confirmationId = draft.confirmationId;
      try {
        if (!confirmationId) {
          update({ progress: 0 });
          const signed = await apiFetchClient.POST(
            "/api/agents/{agentId}/threads/{threadId}/attachments/presign-upload",
            {
              params: target,
              body: { fileName: file.name, mimeType: file.type, sizeBytes: file.size },
              signal,
            },
          );
          if (!signed.data) throw ApiHttpError.fromPayload(signed.response, signed.error);
          const { fileId, uploadUrl, headers } = signed.data;
          await progressUploadTransport((progress) => update({ progress }), signal).putObject({
            url: uploadUrl,
            headers,
            file,
          });
          // Once RustFS accepts a create-only PUT, confirmation retries must use this reservation.
          confirmationId = fileId;
        }
        signal.throwIfAborted();
        update({ progress: "accepted", confirmationId });
        const check = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
        const options = {
          params: { ...target, path: { ...target.path, fileId: confirmationId } },
          signal: check,
        };
        let result = await apiFetchClient.POST(
          "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/confirm",
          options,
        );
        while (
          result.data &&
          (result.data.fileStatus === "pending_scan" || inspecting(result.data))
        ) {
          update({ progress: result.data.fileStatus === "pending_scan" ? "scanning" : "checking" });
          await new Promise<void>((resolve) => setTimeout(resolve, 1000));
          check.throwIfAborted();
          result = await apiFetchClient.GET(
            "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/upload-status",
            options,
          );
        }
        if (!result.data) throw ApiHttpError.fromPayload(result.response, result.error);
        update(checkedStatus(result.data));
      } catch (error) {
        const timeout = error instanceof DOMException && error.name === "TimeoutError";
        const retryable =
          retryableRequest(error) ||
          (error instanceof ApiHttpError &&
            "messageKey" in error &&
            error.messageKey === "errors.storageQuotaExceeded");
        update({
          confirmationId,
          retryable,
          error: timeout
            ? t("shell.copilot.attachmentTimeout")
            : formatApiErrorMessage(error, t("transfer.failed")),
        });
      } finally {
        pending.current.delete(key);
      }
    }
    // Keep browser PUTs and content checks bounded while still queuing the entire selection in order.
    queue.current = queue.current.then(upload);
  }

  function add(files: File[]) {
    if (!limits) return;
    const remaining = limits.maxFiles - drafts.length;
    const rejected = files.slice(remaining);
    setRejection(
      rejected.length
        ? t("transfer.rejection", {
            fileName: rejected.map((file) => file.name).join(", "),
            reason: t("transfer.countLimit", { count: limits.maxFiles }),
          })
        : undefined,
    );
    const allowedMimeExtensions = Object.fromEntries(
      limits.formats.map(({ mimeType, extensions }) => [mimeType, extensions]),
    );
    const added = files.slice(0, remaining).map((original): LocalDraft => {
      // Browsers may omit a code file's MIME type or label .ts as MPEG-2.
      // Only the advertised text extensions can use the plain-text decoder.
      const extension = extractFileExtension(original.name);
      const recording = Object.entries(AGENT_ATTACHMENT_MIME_EXTENSIONS).find(
        ([type, extensions]) =>
          agentAudioContainer(type) && extensions.some((item) => item === extension),
      )?.[0];
      const type =
        recording && ["", "audio/x-wav", "audio/wave", "audio/mp3"].includes(original.type)
          ? recording
          : extension && allowedMimeExtensions["text/plain"]?.includes(extension)
            ? "text/plain"
            : undefined;
      const file =
        type && extension && !allowedMimeExtensions[original.type]?.includes(extension)
          ? new File([original], original.name, {
              type,
              lastModified: original.lastModified,
            })
          : original;
      const item = { key: crypto.randomUUID(), file, progress: "queued" as const };
      if (recording && !allowedMimeExtensions[recording])
        return { ...item, error: t("shell.copilot.documentErrors.TRANSCRIPTION_UNAVAILABLE") };
      const validation = validateUploadFileMeta({
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        maxSizeBytes: limits.maxSizeBytes,
        allowedMimeExtensions,
      });
      if (!validation.ok)
        return { ...item, error: t(validation.messageKey, validation.messageParams) };
      return item;
    });
    setDrafts((items) => [...items, ...added]);
    for (const item of added) if (!item.error) schedule(item);
  }

  const reason = useCallback(
    (code: InvalidAttachment["code"]) => {
      switch (code) {
        case "SCAN_PENDING":
          return t("transfer.scanning");
        case "UNSUPPORTED_FORMAT":
          return t("transfer.unsupportedFormat");
        case "SIZE_LIMIT":
          return t("transfer.sizeLimit", { size: formatBytes(limits!.maxSizeBytes) });
        case "UNAVAILABLE":
          return t("shell.copilot.attachmentUnavailable");
        default:
          return t(`shell.copilot.documentErrors.${code}`);
      }
    },
    [t, formatBytes, limits],
  );

  function checkedStatus(result: Awaited<ReturnType<typeof readStatus>>[number] | undefined) {
    const status = result && "canSend" in result ? result : undefined;
    return {
      checkedModel,
      status,
      retryable: result?.reasonCode === "PROBE_FAILED",
      error: status?.canSend ? undefined : reason(result?.reasonCode ?? "UNAVAILABLE"),
    };
  }

  const checkBeforeSelection = useCallback(
    async (attachmentIds: number[], signal: AbortSignal) => {
      const result = await checkSelection(
        { path: { agentId, threadId }, query: { modelId, reasoningEffort } },
        attachmentIds,
        signal,
      );
      return Array.from(result.values(), (item) => ({
        fileId: item.fileId,
        canSend: "canSend" in item && item.canSend,
        ...("canSend" in item && { facts: item.facts, processingMode: item.processingMode }),
        restriction: item.reasonCode ? reason(item.reasonCode) : null,
      }));
    },
    [agentId, threadId, modelId, reasoningEffort, reason],
  );

  async function check(items: PickedDraft[]) {
    const controller = new AbortController();
    for (const item of items) pending.current.set(item.key, controller);
    const keys = new Set(items.map((item) => item.key));
    try {
      const checked = await checkSelection(
        target,
        items.map(({ candidate }) => candidate.id),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDrafts((current) =>
        current.map((item) => {
          if (!item.candidate || !keys.has(item.key)) return item;
          return { ...item, ...checkedStatus(checked.get(item.candidate.id)) };
        }),
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      const failed = formatApiErrorMessage(error, t("shell.copilot.checkFailed"));
      setDrafts((current) =>
        current.map((item) =>
          keys.has(item.key)
            ? { ...item, error: failed, retryable: retryableRequest(error) }
            : item,
        ),
      );
    } finally {
      for (const item of items) pending.current.delete(item.key);
    }
  }

  // A switch can overtake an upload or candidate check. Re-evaluate its completed
  // reservation without repeating the PUT or discarding the question.
  const refresh = useEffectEvent(async (ids: number[], signal: AbortSignal) => {
    try {
      const results = await readStatus(
        target,
        ids,
        AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      );
      if (signal.aborted) return;
      const byId = new Map(results.map((item) => [item.fileId, item]));
      setDrafts((current) =>
        current.map((item) => {
          if (!item.status || !ids.includes(item.status.fileId)) return item;
          return { ...item, ...checkedStatus(byId.get(item.status.fileId)) };
        }),
      );
    } catch (error) {
      if (signal.aborted) return;
      const message = formatApiErrorMessage(error, t("shell.copilot.checkFailed"));
      setDrafts((current) =>
        current.map((item) =>
          item.status && ids.includes(item.status.fileId)
            ? { ...item, status: undefined, error: message, retryable: retryableRequest(error) }
            : item,
        ),
      );
    }
  });
  useEffect(() => {
    const ids = drafts.flatMap((item) =>
      item.status && item.checkedModel !== checkedModel ? [item.status.fileId] : [],
    );
    if (!limits || !ids.length) return;
    const request = new AbortController();
    void refresh(ids, request.signal);
    return () => request.abort();
  }, [drafts, checkedModel, limits]);

  const retainedIds = new Set(
    drafts.flatMap((item) => {
      const id = item.candidate?.id ?? item.confirmationId;
      return id === undefined ? [] : [id];
    }),
  );

  function pick(files: Candidate[]) {
    if (!limits) return;
    const added = files
      .filter(({ id }) => !retainedIds.has(id))
      .slice(0, limits.maxFiles - drafts.length)
      .map((candidate): PickedDraft => ({
        key: crypto.randomUUID(),
        candidate,
        progress: "checking",
      }));
    if (!added.length) return;
    setRejection(undefined);
    setDrafts((items) => [...items, ...added]);
    void check(added);
  }

  function reject(names: string[]) {
    setRejection(
      t("transfer.rejection", {
        fileName: names.join(", "),
        reason: t("transfer.unsupportedFormat"),
      }),
    );
  }

  function remove(key?: string) {
    setSubmitError(undefined);
    setRejection(undefined);
    for (const [id, controller] of pending.current) {
      if (!key || key === id) {
        pending.current.delete(id);
        // One check covers a batch. Removing one item cannot cancel its siblings.
        if (![...pending.current.values()].includes(controller)) controller.abort();
      }
    }
    setDrafts((items) => (key ? items.filter((item) => item.key !== key) : []));
  }

  function invalidate(invalid: InvalidAttachment[]) {
    const reasons = new Map(invalid.map(({ fileId, code }) => [fileId, code]));
    setDrafts((items) =>
      items.map((item) => {
        const code = item.status && reasons.get(item.status.fileId);
        if (!code) return item;
        const error = reason(code);
        return {
          ...item,
          status: undefined,
          error,
          retryable: code === "SCAN_PENDING" || code === "PROBE_FAILED" || code === "PROBE_PENDING",
        };
      }),
    );
  }

  // A Model Assignment can change after selection. The User must see the new
  // PDF transport before a submission can disclose the original.
  async function recheckPdfs(pdfs: AgentDraft[]) {
    const controller = new AbortController();
    for (const item of pdfs) pending.current.set(item.key, controller);
    setRejection(undefined);
    try {
      const statuses = await readStatus(
        target,
        pdfs.map((draft) => draft.status!.fileId),
        AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      );
      if (controller.signal.aborted) return false;
      const checked = new Map(statuses.map((item) => [item.fileId, item]));
      const invalid: InvalidAttachment[] = [];
      const changes = new Map<string, Availability>();
      for (const draft of pdfs) {
        const { fileId, processingMode } = draft.status!;
        const status = checked.get(fileId);
        if (!status || !("canSend" in status && status.canSend))
          invalid.push({ fileId, code: status?.reasonCode ?? "UNAVAILABLE" });
        else if (status.processingMode !== processingMode) changes.set(draft.key, status);
      }
      if (invalid.length) invalidate(invalid);
      if (changes.size) {
        setDrafts((items) =>
          items.map((item) => {
            const status = changes.get(item.key);
            return status ? { ...item, status } : item;
          }),
        );
        setRejection(t("shell.copilot.pdfModeChanged"));
      }
      return !changes.size && !invalid.length;
    } catch (error) {
      if (!controller.signal.aborted)
        setRejection(formatApiErrorMessage(error, t("shell.copilot.checkFailed")));
      return false;
    } finally {
      for (const item of pdfs) pending.current.delete(item.key);
    }
  }

  function retry(draft: AgentDraft) {
    if (draft.candidate) {
      const next: PickedDraft = {
        key: draft.key,
        candidate: draft.candidate,
        progress: "checking",
      };
      setDrafts((items) => items.map((item) => (item.key === draft.key ? next : item)));
      void check([next]);
      return;
    }
    const next: LocalDraft = {
      key: draft.key,
      file: draft.file,
      confirmationId: draft.confirmationId,
      progress: "queued",
    };
    setDrafts((items) => items.map((item) => (item.key === draft.key ? next : item)));
    schedule(next);
  }

  async function submit(text: string, options?: ComposerSendOptions) {
    setSubmitError(undefined);
    setSubmitting(true);
    try {
      const pdfs = drafts.filter(({ status }) => status?.facts?.kind === "pdf");
      if (pdfs.length && !(await recheckPdfs(pdfs))) return false;
      const files = drafts.map((draft) => {
        const file = draftFile(draft);
        const mode = draft.status!.processingMode;
        return {
          fileId: draft.status!.fileId,
          filename: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          kind:
            mode === "pdfText" || mode === "pdfImages" || mode === "pdfInline" || mode === "pdfFile"
              ? "pdf"
              : mode,
        } satisfies MessageAttachment;
      });
      const result = options?.skillName
        ? await onSendAttachments(text, files, options)
        : await onSendAttachments(text, files);
      if (result.accepted) remove();
      else if (result.details && "invalidAttachments" in result.details)
        invalidate(result.details.invalidAttachments);
      else if (result.details && result.details.reasonCode === "ATTACHMENT_BUDGET_EXCEEDED")
        setSubmitError(t("shell.copilot.attachmentBudget"));
      else if (result.details && result.details.reasonCode === "SKILL_UNAVAILABLE")
        setSubmitError(t("shell.copilot.skills.unavailable"));
      else if (result.details && result.details.reasonCode === "MODEL_OVERRIDE_DISABLED")
        setSubmitError(t("shell.copilot.modelOverride.disabled"));
      else if (result.details && result.details.reasonCode === "MODEL_OVERRIDE_INVALID")
        setSubmitError(t("shell.copilot.modelOverride.invalid"));
      else if (result.details && result.details.reasonCode === "REASONING_EFFORT_UNSUPPORTED")
        setSubmitError(t("shell.copilot.modelOverride.effortUnsupported"));
      else if (result.status === 402) setSubmitError(t("shell.copilot.attachmentQuota"));
      else if (result.status === 429) setSubmitError(t("shell.copilot.attachmentThrottled"));
      else setSubmitError(t("shell.copilot.attachmentSendFailed"));
      const reasonCode =
        !result.accepted && result.details && "reasonCode" in result.details
          ? result.details.reasonCode
          : undefined;
      return {
        accepted: result.accepted,
        clearSkill: result.accepted || reasonCode === "SKILL_UNAVAILABLE",
      };
    } finally {
      setSubmitting(false);
    }
  }

  const visibleDrafts = drafts.map((item) =>
    item.status && item.checkedModel !== checkedModel
      ? {
          ...item,
          status: undefined,
          error: undefined,
          retryable: false,
          progress: "checking" as const,
        }
      : item,
  );
  const ready = visibleDrafts.every(({ status }) => status?.canSend);
  return {
    drafts: visibleDrafts,
    checkBeforeSelection,
    pick,
    retainedIds,
    rejection: submitError ?? rejection,
    add,
    reject,
    remove,
    retry,
    submit,
    submitting,
    submitDisabled: submitting || (drafts.length > 0 && (!limits || !ready)),
  };
}
