import { Cancel01Icon, PaperclipIcon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { AttachmentReceipt } from "@workspace/agent/client";
import { AGENT_ATTACHMENT_UPLOAD_PERMISSIONS, type MessageAttachment } from "@workspace/shared";
import { AgentComposer } from "@workspace/ui/blocks/agent-copilot";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { Button } from "@workspace/ui/components/button";
import { FileInput, FileInputTrigger } from "@workspace/ui/components/file-input";
import { Progress } from "@workspace/ui/components/progress";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { cn } from "@workspace/ui/lib/utils";
import { type ComponentProps, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAttachmentQueryOptions } from "../../lib/attachment-query";
import { useHasPermission } from "../../lib/authz";
import { useAdminFormat } from "../../lib/format";
import { localPreview, useFilePreview } from "../file-preview";
import { type AgentDraft, useAgentAttachmentQueue } from "./attachment-queue";

function DraftStatus({ draft, name }: { draft: AgentDraft; name: string }) {
  const t = useTranslations();
  const { formatNumber } = useAdminFormat();
  const { progress, error, status } = draft;
  const label =
    error ??
    (status?.canSend
      ? t("shell.copilot.attachmentReady", {
          mode: t(`shell.copilot.processingMode.${status.processingMode}`),
        })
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
  const allowed = useHasPermission(AGENT_ATTACHMENT_UPLOAD_PERMISSIONS);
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
  const preview = useFilePreview(
    drafts.map((draft) => (draft.error ? undefined : localPreview(draft.key, draft.file))),
  );
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const busy = composer.loading || composer.streaming || submitting;
  const extensions = [...new Set(limits?.formats.flatMap(({ extensions }) => extensions))];
  const hint =
    limits &&
    [
      transfer("attachmentLimits", {
        formats: extensions.join(", "),
        size: formatBytes(limits.maxSizeBytes),
      }),
      transfer("countLimit", { count: limits.maxFiles }),
    ].join(" · ");

  function remove(key?: string) {
    setSubmitError(undefined);
    queue.remove(key);
    trigger.current?.focus();
  }

  async function submit(text: string) {
    setSubmitError(undefined);
    setSubmitting(true);
    try {
      const result = await onSendAttachments(
        text,
        drafts.map(({ file, status }) => ({
          fileId: status!.fileId,
          filename: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          kind: status!.processingMode,
        })),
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
        onFiles={limits && !busy ? queue.add : undefined}
        actions={
          limits && (
            <>
              <span className="sr-only" id={hintId}>
                {hint}
              </span>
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
            </>
          )
        }
        attachments={
          <>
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
                <ScrollArea className="max-h-48">
                  <ol aria-label={transfer("attachmentFiles")} className="space-y-1.5 pb-1">
                    {drafts.map((draft, index) => {
                      const { file, key } = draft;
                      const name = drafts.some(
                        (other) => other.key !== key && other.file.name === file.name,
                      )
                        ? t("attachmentIndex", { index: index + 1, name: file.name })
                        : file.name;
                      return (
                        <li
                          key={key}
                          className="flex min-w-0 items-center gap-2 rounded-lg border bg-background px-2 py-1.5"
                        >
                          <FileTypeIcon fileName={file.name} size={28} />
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
                          {draft.retryable && (
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={busy || !limits}
                              aria-label={transfer(
                                draft.confirmationId ? "retryConfirmation" : "retryFile",
                                { fileName: name },
                              )}
                              onClick={() => {
                                queue.retry(draft);
                                trigger.current?.focus();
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
