import {
  Cancel01Icon,
  InformationCircleIcon,
  FolderOpenIcon,
  PlusSignIcon,
  Upload01Icon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import { createDialogController } from "@ui-sdk/react/dialog";
import type { AttachmentReceipt } from "@workspace/agent/client";
import {
  AGENT_ATTACHMENT_READ_PERMISSIONS,
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  AGENT_CANDIDATE_SOURCES,
  type MessageAttachment,
} from "@workspace/shared";
import { AgentComposer } from "@workspace/ui/blocks/agent-copilot";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { FileInput, createFileInputController } from "@workspace/ui/components/file-input";
import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/popover";
import { Progress } from "@workspace/ui/components/progress";
import { cn } from "@workspace/ui/lib/utils";
import { type ComponentProps, useId, useState } from "react";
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
  const shell = useTranslations("shell");
  if (image.isError)
    return (
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        className="relative z-10"
        title={t("thumbnailFailed")}
        aria-label={t("thumbnailFailed") + " " + shell("retry")}
        onClick={() => void image.refetch()}
      >
        <HugeiconsIcon aria-hidden="true" icon={RefreshIcon} />
      </Button>
    );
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
  const animated = status?.facts?.kind === "image" && status.facts.frames > 1;
  const label =
    error ??
    (status?.canSend
      ? t("shell.copilot.attachmentReady", {
          mode: animated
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
  const compact = status?.canSend && !error;
  const pdf = status?.facts?.kind === "pdf" && (
    <PdfReadability facts={status.facts} mode={status.processingMode} />
  );
  // Keep the live announcement in the DOM even when the details popover is closed.
  const details = (
    <>
      {label}
      {pdf}
    </>
  );
  return (
    <>
      {compact && animated && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 rounded-b-lg bg-black/65 py-0.5 text-center text-xs text-white"
        >
          {t("shell.copilot.firstFrameBadge")}
        </span>
      )}
      {compact && (pdf || status.processingMode === "audio") && (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t("shell.copilot.attachmentDetails", { name })}
                className="absolute top-0 left-0 rounded-full text-muted-foreground group-focus-within/draft:opacity-100 group-hover/draft:opacity-100 pointer-fine:opacity-0"
              />
            }
          >
            <HugeiconsIcon aria-hidden="true" icon={InformationCircleIcon} />
          </PopoverTrigger>
          <PopoverContent
            aria-label={t("shell.copilot.attachmentDetails", { name })}
            side="top"
            align="start"
            className="max-h-60 w-64 gap-1 overflow-y-auto p-3 text-xs"
          >
            {details}
          </PopoverContent>
        </Popover>
      )}
      <span
        className={
          compact ? "sr-only" : "mt-1 flex items-center gap-1 text-xs text-muted-foreground"
        }
      >
        <output
          className={cn("wrap-anywhere", error && "text-destructive")}
          aria-live="polite"
          aria-atomic="true"
        >
          <span className="sr-only">{name} </span>
          {details}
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
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [upload] = useState(createFileInputController);
  const [picker] = useState(() => createDialogController());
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

  function remove(key: string) {
    setSubmitError(undefined);
    queue.remove(key);
    trigger?.focus();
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
            kind:
              mode === "pdfText" ||
              mode === "pdfImages" ||
              mode === "pdfInline" ||
              mode === "pdfFile"
                ? "pdf"
                : mode,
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
              <DropdownMenu>
                <DropdownMenuTrigger
                  ref={setTrigger}
                  disabled={busy}
                  render={
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="rounded-full"
                      aria-label={t("addAttachment")}
                      aria-describedby={hintId}
                      title={t("addAttachment")}
                    />
                  }
                >
                  <HugeiconsIcon
                    aria-hidden="true"
                    className="size-5"
                    icon={PlusSignIcon}
                    strokeWidth={2}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" className="w-max">
                  {canUpload && (
                    <DropdownMenuItem disabled={busy} onSelect={() => upload.open()}>
                      <HugeiconsIcon aria-hidden="true" icon={Upload01Icon} />
                      {t("uploadFiles")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem disabled={busy} onSelect={() => void picker.open()}>
                    <HugeiconsIcon aria-hidden="true" icon={FolderOpenIcon} />
                    {t("availableFiles")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {/* Both targets must outlive the menu items that launch them. */}
              {canUpload && (
                <FileInput
                  controller={upload}
                  className="hidden"
                  multiple
                  accept={extensions.join(",")}
                  value={[]}
                  onValueChange={queue.add}
                  onReject={(items) => queue.reject(items.map(({ file }) => file.name))}
                  disabled={busy}
                  announcement={() => null}
                />
              )}
              <FilePicker
                permission={AGENT_ATTACHMENT_READ_PERMISSIONS}
                label={t("availableFiles")}
                menu={{ controller: picker, trigger }}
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
              <div className="w-full min-w-0 px-2 pt-1">
                <ol
                  aria-label={transfer("attachmentFiles")}
                  className="flex min-w-0 items-start gap-3 overflow-x-auto overscroll-x-contain py-2 pr-2 pl-1"
                >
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
                      <li key={key} className="group/draft relative w-16 shrink-0">
                        <div
                          className={cn(
                            "flex aspect-square flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border bg-background [&>img]:size-full [&>img]:object-cover",
                            draft.error && "border-destructive",
                          )}
                        >
                          {image && draft.file ? (
                            <AttachmentThumbnail image={draft.file} />
                          ) : image && draft.status?.canSend ? (
                            <CandidateThumbnail source={image} />
                          ) : (
                            <>
                              <FileTypeIcon fileName={file.name} size={28} />
                              <span
                                className="w-full truncate px-1.5 text-center text-xs"
                                title={name}
                              >
                                {file.name}
                              </span>
                            </>
                          )}
                        </div>
                        {preview.canPreview(key) && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="absolute inset-x-0 top-0 aspect-square h-auto w-full hover:bg-foreground/5"
                            aria-label={transfer("previewFile", { fileName: name })}
                            title={name + " · " + formatBytes(file.size)}
                            onClick={() => preview.open(key)}
                          />
                        )}
                        <DraftStatus draft={draft} name={name} />
                        {draft.retryable && (
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="outline"
                            className="absolute -top-1.5 -left-1 rounded-full shadow-sm"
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
                              trigger?.focus();
                            }}
                          >
                            <HugeiconsIcon aria-hidden="true" icon={RefreshIcon} />
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="outline"
                          className="absolute -top-1.5 -right-1.5 rounded-full shadow-sm"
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
