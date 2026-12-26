import { AlertCircleIcon, Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { messageAttachmentViewSchema, PERMISSIONS } from "@tenson/shared";
import { FileTypeIcon } from "@tenson/ui/blocks/file-type-icon";
import { Button } from "@tenson/ui/components/button";
import { cn } from "@tenson/ui/lib/utils";
import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { apiFetchClient } from "../../../lib/api/client";
import { useControlledDownload } from "../../../lib/api/file-transfer";
import { useHasPermission } from "../../../lib/auth/authz";
import { useAdminFormat } from "../../../lib/i18n/format";
import { type FileAccess, storedPreview, useFilePreview } from "../../attachments/file-preview";
import { useAgentId } from "../shared/agent-context";
import { AttachmentThumbnail, useThumbnails } from "./attachment-thumbnail";
const view = z.array(
  z.union([messageAttachmentViewSchema, z.object({ unavailable: z.literal(true) })]),
);

function messageAccess(agentId: string, threadId: string, messageId: string): FileAccess {
  const target = { agentId, threadId } as const;
  return {
    async requestPreview(fileId, signal) {
      const result = await apiFetchClient.POST(
        "/api/agents/{agentId}/threads/{threadId}/attachments/previews",
        {
          params: { path: target },
          body: { messageId, attachmentIds: [fileId], original: true },
          signal,
          cache: "no-store",
        },
      );
      return { ...result, data: result.data?.[0] };
    },
    requestDownload(fileId) {
      return apiFetchClient.GET(
        "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/download-url",
        {
          params: { path: { ...target, fileId }, query: { messageId } },
          cache: "no-store",
        },
      );
    },
  };
}

export function MessageAttachments({
  threadId,
  messageId,
  attachments,
}: {
  threadId: string;
  messageId: string;
  attachments: unknown;
}) {
  const t = useTranslations("shell.copilot");
  const transfer = useTranslations("transfer");
  const canRead = useHasPermission(PERMISSIONS.SYSTEM_FILE_DOWNLOAD);
  const { formatBytes } = useAdminFormat();
  const access = messageAccess(useAgentId(), threadId, messageId);
  const files = useMemo(() => view.safeParse(attachments).data ?? [], [attachments]);
  const { list, thumbnails } = useThumbnails(threadId, messageId, files, canRead);
  const preview = useFilePreview(
    files.map((file) =>
      "fileId" in file && thumbnails.get(file.fileId) !== "UNAVAILABLE"
        ? storedPreview(
            {
              id: file.fileId,
              originalName: file.filename,
              mimeType: file.mimeType,
              sizeBytes: file.sizeBytes,
            },
            access,
          )
        : undefined,
    ),
  );
  const { pending, download } = useControlledDownload();
  if (!files.length) return null;
  return (
    <>
      <ol
        ref={list}
        className="flex max-w-full min-w-0 gap-2 overflow-x-auto overscroll-x-contain"
        aria-label={t("sentAttachments")}
      >
        {files.map((file, index) => {
          if (!canRead || !("fileId" in file) || thumbnails.get(file.fileId) === "UNAVAILABLE")
            return (
              <li
                key={"unavailable-" + index}
                title={t("sentAttachmentUnavailable")}
                className="grid size-16 shrink-0 place-items-center rounded-lg border border-dashed text-muted-foreground"
              >
                <HugeiconsIcon icon={AlertCircleIcon} aria-hidden="true" className="size-5" />
                <span className="sr-only">{t("sentAttachmentUnavailable")}</span>
              </li>
            );
          const { fileId, filename, sizeBytes } = file;
          const thumbnail = thumbnails.get(fileId) ?? file.previewError;
          const name = files.some(
            (other, i) => i !== index && "filename" in other && other.filename === filename,
          )
            ? t("attachmentIndex", { index: index + 1, name: filename })
            : filename;
          const canPreview = preview.canPreview(fileId);
          const error =
            typeof thumbnail === "string"
              ? t(thumbnail === "STORAGE_LIMIT" ? "thumbnailStorageLimit" : "thumbnailFailed")
              : undefined;
          const description = [
            formatBytes(sizeBytes),
            file.kind === "pdf" && t("pdfFollowUp"),
            error,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li
              key={fileId}
              className="group/file relative grid size-16 shrink-0 place-items-center overflow-hidden rounded-lg border bg-background text-foreground [&>img]:size-full [&>img]:object-cover"
              title={name + " · " + description}
            >
              {thumbnail instanceof Blob ? (
                <AttachmentThumbnail image={thumbnail} />
              ) : (
                <FileTypeIcon fileName={filename} size={32} />
              )}
              {canPreview && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute inset-0 size-full hover:bg-foreground/5 focus-visible:ring-inset"
                  aria-label={transfer("previewFile", { fileName: name })}
                  aria-description={description}
                  onClick={() => preview.open(fileId)}
                />
              )}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className={cn(
                  "absolute focus-visible:ring-inset",
                  canPreview
                    ? "right-0.5 bottom-0.5 rounded-full bg-background/90 shadow-sm group-focus-within/file:opacity-100 group-hover/file:opacity-100 pointer-fine:opacity-0"
                    : "inset-0 size-full items-end justify-end p-1",
                )}
                disabled={pending}
                aria-label={transfer("downloadFile", { fileName: name })}
                aria-description={canPreview ? undefined : description}
                onClick={() => void download(fileId, () => access.requestDownload(fileId))}
              >
                <HugeiconsIcon icon={Download04Icon} aria-hidden="true" />
              </Button>
              {error && (
                <output className="pointer-events-none absolute top-0.5 left-0.5 rounded-full bg-background text-destructive">
                  <HugeiconsIcon icon={AlertCircleIcon} aria-hidden="true" className="size-4" />
                  <span className="sr-only">{error}</span>
                </output>
              )}
            </li>
          );
        })}
      </ol>
      {preview.dialog}
    </>
  );
}
