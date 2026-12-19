import type { ApiComponents } from "@workspace/api-client";
import {
  extractFileExtension,
  type InvalidAttachment,
  validateUploadFileMeta,
} from "@workspace/shared";
import { useEffect, useRef, useState } from "react";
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

type Target = { agentId: "copilot"; threadId: string };

export function useAgentAttachmentQueue(target: Target, limits?: Capabilities) {
  const t = useTranslations();
  const { formatBytes } = useAdminFormat();
  const [drafts, setDrafts] = useState<AgentDraft[]>([]);
  const [rejection, setRejection] = useState<string>();
  const pending = useRef(new Map<string, AbortController>());
  const queue = useRef(Promise.resolve());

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
              params: { path: target },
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
        const options = { params: { path: { ...target, fileId: confirmationId } }, signal: check };
        let result = await apiFetchClient.POST(
          "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/confirm",
          options,
        );
        while (result.data?.fileStatus === "pending_scan") {
          update({ progress: "scanning" });
          await new Promise<void>((resolve) => setTimeout(resolve, 1000));
          check.throwIfAborted();
          result = await apiFetchClient.GET(
            "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/upload-status",
            options,
          );
        }
        if (!result.data) throw ApiHttpError.fromPayload(result.response, result.error);
        const status = result.data;
        if (
          status.fileStatus !== "ready" ||
          status.probeStatus !== "not_required" ||
          !status.canSend
        ) {
          update({ error: t("shell.copilot.attachmentUnavailable") });
          return;
        }
        update({ status });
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
      const file =
        extension &&
        !allowedMimeExtensions[original.type]?.includes(extension) &&
        allowedMimeExtensions["text/plain"]?.includes(extension)
          ? new File([original], original.name, {
              type: "text/plain",
              lastModified: original.lastModified,
            })
          : original;
      const item = { key: crypto.randomUUID(), file, progress: "queued" as const };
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

  function reason(code: InvalidAttachment["code"]) {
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
  }

  async function check(items: PickedDraft[]) {
    const controller = new AbortController();
    for (const item of items) pending.current.set(item.key, controller);
    const keys = new Set(items.map((item) => item.key));
    try {
      const result = await apiFetchClient.POST(
        "/api/agents/{agentId}/threads/{threadId}/attachments/candidates/check",
        {
          params: { path: target },
          body: { attachmentIds: items.map(({ candidate }) => candidate.id) },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        },
      );
      if (!result.data) throw ApiHttpError.fromPayload(result.response, result.error);
      if (controller.signal.aborted) return;
      const checked = new Map(result.data.map((status) => [status.fileId, status]));
      setDrafts((current) =>
        current.map((item) => {
          if (!item.candidate || !keys.has(item.key)) return item;
          const status = checked.get(item.candidate.id);
          if (!status || !("canSend" in status && status.canSend)) {
            return { ...item, error: reason(status?.reasonCode ?? "UNAVAILABLE") };
          }
          return { ...item, status };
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

  function move(index: number, offset: -1 | 1) {
    setDrafts((items) => items.toSpliced(index, 1).toSpliced(index + offset, 0, items[index]!));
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
        return { ...item, status: undefined, error, retryable: code === "SCAN_PENDING" };
      }),
    );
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

  const ids = drafts.flatMap(({ status }) => (status?.canSend ? [status.fileId] : []));
  return {
    drafts,
    pick,
    move,
    retainedIds,
    rejection,
    add,
    reject,
    remove,
    retry,
    invalidate,
    ids,
    ready: ids.length === drafts.length,
  };
}
