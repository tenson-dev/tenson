import {
  ArrowDown02Icon,
  ArrowUp02Icon,
  Cancel01Icon,
  PaperclipIcon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import type { AttachmentReceipt } from "@workspace/agent/client";
import {
  AGENT_ATTACHMENT_READ_PERMISSIONS,
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  AGENT_CANDIDATE_SOURCES,
  agentAudioContainer,
  type MessageAttachment,
} from "@workspace/shared";
import { AgentComposer } from "@workspace/ui/blocks/agent-copilot";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { Button } from "@workspace/ui/components/button";
import { FileInput, FileInputTrigger } from "@workspace/ui/components/file-input";
import { Progress } from "@workspace/ui/components/progress";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { cn } from "@workspace/ui/lib/utils";
import { type ComponentProps, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { $api, apiFetchClient } from "../../lib/api";
import { useAttachmentQueryOptions } from "../../lib/attachment-query";
import { useHasPermission } from "../../lib/authz";
import { useAdminFormat } from "../../lib/format";
import { FilePicker } from "../file-picker";
import { type FileAccess, localPreview, storedPreview, useFilePreview } from "../file-preview";
import { QueryErrorAlert } from "../query-error-alert";
import { type AgentDraft, draftFile, useAgentAttachmentQueue } from "./attachment-queue";
import { AttachmentThumbnail } from "./attachment-thumbnail";
import { PdfReadability } from "./pdf-readability";

function CandidateThumbnail({ source }: { source: NonNullable<ReturnType<typeof storedPreview>> }) {
  const t = useTranslations("shell.copilot");
  const image = useQuery({
    ...useAttachmentQueryOptions(),
    queryKey: ["attachment-thumbnail", source.id],
    queryFn: ({ signal }) => source.load(signal),
    staleTime: Infinity,
  });
  if (image.isError)
    return <QueryErrorAlert message={t("thumbnailFailed")} onRetry={() => void image.refetch()} />;
  return image.data ? (
    <AttachmentThumbnail image={image.data} />
  ) : (
    <FileTypeIcon fileName={source.name} size={28} />
  );
}

function DraftStatus({ draft, name }: { draft: AgentDraft; name: string }) {
  const t = useTranslations();
  const { formatNumber } = useAdminFormat();
  const { progress, error, status } = draft;
  const label =
    error ??
    (status?.canSend
      ? t("shell.copilot.attachmentReady", {
          mode:
            status.facts?.kind === "image" && status.facts.frames > 1
              ? t("shell.copilot.firstFrame")
              : t(`shell.copilot.processingMode.${status.processingMode}`),
        })
      : progress === "checking"
        ? t("shell.copilot.checking")
        : progress === "queued"
          ? t("transfer.queued")
          : progress === "scanning"
            ? t("transfer.scanning")
            : progress === "accepted"
              ? t("transfer.confirming")
              : t("transfer.uploading"));
  const uploading = typeof progress === "number" && !error;
  return (
    <>
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <output
          className={cn("break-words", error && "text-destructive")}
          aria-live="polite"
          aria-atomic="true"
        >
          <span className="sr-only">{name} </span>
          {label}
          {status?.facts?.kind === "pdf" && (
            <PdfReadability facts={status.facts} mode={status.processingMode} />
          )}
        </output>
        {uploading && <span>{formatNumber(progress / 100, { style: "percent" })}</span>}
      </span>
      {uploading && (
        <Progress
          value={progress}
          aria-label={t("transfer.uploadProgress", { fileName: name })}
          className="mt-1 **:data-[slot=progress-track]:h-1"
        />
      )}
    </>
  );
}

type ComposerProps = ComponentProps<typeof AgentComposer> & {
  agentId: "copilot";
  threadId: string;
  onSendAttachments: (text: string, files: MessageAttachment[]) => Promise<AttachmentReceipt>;
};

export function AgentAttachmentComposer({
  agentId,
  threadId,
  onSendAttachments,
  ...composer
}: ComposerProps) {
  const t = useTranslations("shell.copilot");
  const transfer = useTranslations("transfer");
  const { formatBytes } = useAdminFormat();
  const sources = useTranslations("files.sources");
  const allowed = useHasPermission(AGENT_ATTACHMENT_READ_PERMISSIONS);
  const canUpload = useHasPermission(AGENT_ATTACHMENT_UPLOAD_PERMISSIONS);
  const target = { agentId, threadId };
  const capabilities = $api.useQuery(
    "get",
    "/api/agents/{agentId}/threads/{threadId}/attachments/capabilities",
    { params: { path: target } },
    { ...useAttachmentQueryOptions(), enabled: allowed, refetchOnWindowFocus: false },
  );
  const limits = allowed && !capabilities.isError ? capabilities.data : undefined;
  const queue = useAgentAttachmentQueue(target, limits);
  const { drafts, rejection } = queue;
  const access: Pick<FileAccess, "requestPreview"> = {
    requestPreview: (fileId, signal) =>
      apiFetchClient.GET(
        "/api/agents/{agentId}/threads/{threadId}/attachments/candidates/{fileId}/preview-url",
        { params: { path: { ...target, fileId } }, signal },
      ),
  };
  const previews = drafts.map((draft) =>
    draft.error
      ? undefined
      : draft.candidate
        ? storedPreview(draft.candidate, access, draft.key)
        : localPreview(draft.key, draft.file),
  );
  const preview = useFilePreview(previews);
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const hintId = useId();
  const busy = composer.loading || composer.streaming || submitting;
  const extensions = [...new Set(limits?.formats.flatMap(({ extensions }) => extensions))];
  const recordingHint = limits?.formats.some((item) => item.processingMode === "audio")
    ? t("audioLimits", { size: formatBytes(limits.maxSizeBytes) })
    : t("documentErrors.TRANSCRIPTION_UNAVAILABLE");
  const hint =
    limits &&
    [
      transfer("attachmentLimits", {
        formats: extensions.join(", "),
        size: formatBytes(limits.maxSizeBytes),
      }),
      transfer("countLimit", { count: limits.maxFiles }),
      recordingHint,
    ].join(" · ");

  function remove(key?: string) {
    setSubmitError(undefined);
    queue.remove(key);
    (trigger.current ?? pickerTrigger.current)?.focus();
  }

  async function submit(text: string) {
    setSubmitError(undefined);
    setSubmitting(true);
    try {
      const pdfs = drafts.filter(({ status }) => status?.facts?.kind === "pdf");
      if (pdfs.length && !(await queue.recheckPdfs(pdfs))) return false;
      const result = await onSendAttachments(
        text,
        drafts.map((draft) => {
          const file = draftFile(draft);
          const mode = draft.status!.processingMode;
          return {
            fileId: draft.status!.fileId,
            filename: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
            kind: mode === "pdfText" || mode === "pdfInline" || mode === "pdfFile" ? "pdf" : mode,
          };
        }),
      );
      if (result.accepted) queue.remove();
      else if (result.details && "invalidAttachments" in result.details)
        queue.invalidate(result.details.invalidAttachments);
      else if (result.details && result.details.reasonCode === "ATTACHMENT_BUDGET_EXCEEDED")
        setSubmitError(t("attachmentBudget"));
      else if (result.status === 402) setSubmitError(t("attachmentQuota"));
      else if (result.status === 429) setSubmitError(t("attachmentThrottled"));
      else setSubmitError(t("attachmentSendFailed"));
      return result.accepted;
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <AgentComposer
        {...composer}
        submitDisabled={submitting || (drafts.length > 0 && (!limits || !queue.ready))}
        onSend={drafts.length ? submit : composer.onSend}
        onFiles={limits && canUpload && !busy ? queue.add : undefined}
        actions={
          limits && (
            <>
              <span className="sr-only" id={hintId}>
                {hint}
              </span>
              {canUpload && (
                <FileInput
                  multiple
                  accept={extensions.join(",")}
                  value={[]}
                  onValueChange={queue.add}
                  onReject={(items) => queue.reject(items.map(({ file }) => file.name))}
                  disabled={busy}
                  announcement={() => null}
                >
                  <FileInputTrigger
                    ref={trigger}
                    aria-label={t("uploadFiles")}
                    aria-describedby={hintId}
                    title={hint}
                    className="size-8 rounded-lg border-transparent bg-transparent p-0 shadow-none"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={PaperclipIcon} strokeWidth={2} />
                  </FileInputTrigger>
                </FileInput>
              )}
              <FilePicker
                permission={AGENT_ATTACHMENT_READ_PERMISSIONS}
                label={t("availableFiles")}
                hint={recordingHint}
                compact
                triggerRef={pickerTrigger}
                queryOptions={(query) =>
                  $api.queryOptions(
                    "get",
                    "/api/agents/{agentId}/threads/{threadId}/attachments/candidates",
                    { params: { path: target, query } },
                  )
                }
                sources={AGENT_CANDIDATE_SOURCES.map((value) => ({ value, label: sources(value) }))}
                access={access}
                disabled={busy}
                extensions={extensions}
                sizeLimit={limits.maxSizeBytes}
                maxFiles={limits.maxFiles}
                retainedIds={queue.retainedIds}
                remaining={limits.maxFiles - drafts.length}
                onSelect={queue.pick}
                checkSelection={queue.checkBeforeSelection}
              />
            </>
          )
        }
        attachments={
          <>
            {allowed && capabilities.isError && (
              <QueryErrorAlert
                className="m-2 grow"
                message={t("attachmentCapabilitiesFailed")}
                onRetry={() => void capabilities.refetch()}
              />
            )}
            {drafts.length > 0 && (
              <div className="w-full px-3 pt-2">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {transfer("attachmentFiles")} · {drafts.length}/{limits?.maxFiles}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={submitting}
                    onClick={() => remove()}
                  >
                    {t("clearAttachments")}
                  </Button>
                </div>
                {drafts.some((d) => agentAudioContainer(draftFile(d).type)) && (
                  <p className="pb-1 text-xs text-muted-foreground">{recordingHint}</p>
                )}
                <span className="sr-only" aria-live="polite">
                  {announcement}
                </span>
                <ScrollArea className="max-h-48">
                  <ol aria-label={transfer("attachmentFiles")} className="space-y-1.5 pb-1">
                    {drafts.map((draft, index) => {
                      const { key } = draft;
                      const file = draftFile(draft);
                      const image =
                        allowed && previews[index]?.kind === "image" ? previews[index] : undefined;
                      const name = drafts.some(
                        (other) => other.key !== key && draftFile(other).name === file.name,
                      )
                        ? t("attachmentIndex", { index: index + 1, name: file.name })
                        : file.name;
                      return (
                        <li
                          key={key}
                          className="flex min-w-0 items-center gap-2 rounded-lg border bg-background px-2 py-1.5"
                        >
                          {image && draft.file ? (
                            <AttachmentThumbnail image={draft.file} />
                          ) : image && draft.status?.canSend ? (
                            <CandidateThumbnail source={image} />
                          ) : (
                            <FileTypeIcon fileName={file.name} size={28} />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              {preview.canPreview(key) ? (
                                <Button
                                  type="button"
                                  variant="link"
                                  size="xs"
                                  className="h-auto min-w-0 shrink justify-start p-0"
                                  aria-label={transfer("previewFile", { fileName: name })}
                                  title={file.name}
                                  onClick={() => preview.open(key)}
                                >
                                  <span className="truncate">{name}</span>
                                </Button>
                              ) : (
                                <span className="truncate text-sm" title={file.name}>
                                  {name}
                                </span>
                              )}
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {formatBytes(file.size)}
                              </span>
                            </div>
                            <DraftStatus draft={draft} name={name} />
                          </div>
                          {drafts.length > 1 &&
                            ([-1, 1] as const).map((offset) => {
                              const destination = index + offset;
                              const blocked = destination < 0 || destination >= drafts.length;
                              return (
                                <Button
                                  key={offset}
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={busy}
                                  aria-disabled={blocked}
                                  className="aria-disabled:opacity-40"
                                  aria-label={transfer(offset === -1 ? "moveUp" : "moveDown", {
                                    fileName: name,
                                  })}
                                  onClick={() => {
                                    if (blocked) return;
                                    queue.move(index, offset);
                                    setAnnouncement(
                                      t("attachmentIndex", {
                                        index: destination + 1,
                                        name: file.name,
                                      }),
                                    );
                                  }}
                                >
                                  <HugeiconsIcon
                                    aria-hidden="true"
                                    icon={offset === -1 ? ArrowUp02Icon : ArrowDown02Icon}
                                  />
                                </Button>
                              );
                            })}
                          {draft.retryable && (
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={busy || !limits}
                              aria-label={
                                draft.candidate || draft.progress === "checking"
                                  ? t("retryCheck", { name })
                                  : transfer(
                                      draft.confirmationId ? "retryConfirmation" : "retryFile",
                                      { fileName: name },
                                    )
                              }
                              onClick={() => {
                                queue.retry(draft);
                                (trigger.current ?? pickerTrigger.current)?.focus();
                              }}
                            >
                              <HugeiconsIcon aria-hidden="true" icon={RefreshIcon} />
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={submitting}
                            aria-label={transfer("removeFile", { fileName: name })}
                            onClick={() => remove(key)}
                          >
                            <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} />
                          </Button>
                        </li>
                      );
                    })}
                  </ol>
                </ScrollArea>
              </div>
            )}
            {(submitError || rejection) && (
              <p className="w-full px-3 pt-2 text-xs wrap-anywhere text-destructive" role="alert">
                {submitError || rejection}
              </p>
            )}
          </>
        }
      />
      {preview.dialog}
    </>
  );
}
