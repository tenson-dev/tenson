import { Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { messageAttachmentViewSchema, PERMISSIONS } from "@workspace/shared";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { Button } from "@workspace/ui/components/button";
import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { apiFetchClient } from "../../lib/api";
import { useHasPermission } from "../../lib/authz";
import { useControlledDownload } from "../../lib/file-transfer";
import { useAdminFormat } from "../../lib/format";
import { type FileAccess, PreviewName, storedPreview, useFilePreview } from "../file-preview";
import { AttachmentThumbnail, useThumbnails } from "./attachment-thumbnail";

const view = z.array(
  z.union([messageAttachmentViewSchema, z.object({ unavailable: z.literal(true) })]),
);

function messageAccess(threadId: string, messageId: string): FileAccess {
  const target = { agentId: "copilot", threadId } as const;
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
  const access = messageAccess(threadId, messageId);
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
      <ol ref={list} className="mt-2 space-y-1.5" aria-label={t("sentAttachments")}>
        {files.map((file, index) => {
          if (!canRead || !("fileId" in file) || thumbnails.get(file.fileId) === "UNAVAILABLE")
            return (
              <li key={index} className="text-sm opacity-80">
                {t("sentAttachmentUnavailable")}
              </li>
            );
          const { fileId, filename, sizeBytes } = file;
          const thumbnail = thumbnails.get(fileId) ?? file.previewError;
          const name = files.some(
            (other, i) => i !== index && "filename" in other && other.filename === filename,
          )
            ? t("attachmentIndex", { index: index + 1, name: filename })
            : filename;
          return (
            <li
              key={fileId}
              className="flex min-w-0 items-center gap-2 rounded-lg border bg-background px-2 py-1.5 text-foreground"
            >
              {thumbnail instanceof Blob ? (
                <AttachmentThumbnail image={thumbnail} />
              ) : (
                <FileTypeIcon fileName={filename} size={28} />
              )}
              <div className="min-w-0 flex-1">
                {preview.canPreview(fileId) ? (
                  <PreviewName name={name} onClick={() => preview.open(fileId)} />
                ) : (
                  <span className="block truncate text-sm" title={name}>
                    {name}
                  </span>
                )}
                <div className="text-xs text-muted-foreground">{formatBytes(sizeBytes)}</div>
                {file.kind === "pdf" && (
                  <p className="text-xs text-muted-foreground">{t("pdfFollowUp")}</p>
                )}
                {typeof thumbnail === "string" && (
                  <output className="block text-xs text-destructive">
                    {t(thumbnail === "STORAGE_LIMIT" ? "thumbnailStorageLimit" : "thumbnailFailed")}
                  </output>
                )}
              </div>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={pending}
                aria-label={transfer("downloadFile", { fileName: name })}
                onClick={() => void download(fileId, () => access.requestDownload(fileId))}
              >
                <HugeiconsIcon icon={Download04Icon} aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ol>
      {preview.dialog}
    </>
  );
}
