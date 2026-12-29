import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { FILE_SELECTION_PERMISSIONS, filePreviewKind, PERMISSIONS } from "@tenson/shared";
import { FilePreview, type FilePreviewProps } from "@tenson/ui/blocks/file-preview";
import { Button } from "@tenson/ui/components/button";
import { useUiLabels } from "@tenson/ui/lib/labels";
import { useCallback, useId, useState } from "react";
import { useTranslations } from "use-intl";

import { ApiHttpError, formatApiErrorMessage } from "../../lib/api/api-error";
import { apiFetchClient } from "../../lib/api/client";
import {
  type ControlledDownloadResult,
  requestFileDownload,
  useControlledDownload,
} from "../../lib/api/file-transfer";
import { useAttachmentQueryOptions } from "../../lib/attachments/query";
import { useHasPermission } from "../../lib/auth/authz";
import { useAdminFormat } from "../../lib/i18n/format";

type Attachment = ApiComponents["schemas"]["AttachmentItem"];
export interface FileAccess {
  requestDownload: (id: number) => Promise<ControlledDownloadResult>;
  requestPreview: (
    id: number,
    signal: AbortSignal,
  ) => Promise<{
    data?: ApiComponents["schemas"]["FilePreviewUrlResponse"];
    error?: unknown;
    response: Response;
  }>;
}

export const managedFileAccess: FileAccess = {
  requestDownload: requestFileDownload,
  requestPreview: (id, signal) =>
    apiFetchClient.GET("/api/files/{id}/preview-url", { params: { path: { id } }, signal }),
};

interface PreviewSource {
  id: number | string;
  name: string;
  sizeBytes: number;
  kind: FilePreviewProps["kind"];
  load: (signal: AbortSignal) => Promise<Blob>;
  download?: () => Promise<ControlledDownloadResult>;
}

export function storedPreview(
  file: Attachment,
  access: Pick<FileAccess, "requestPreview"> &
    Partial<Pick<FileAccess, "requestDownload">> = managedFileAccess,
  key: PreviewSource["id"] = file.id,
): PreviewSource | undefined {
  const kind = filePreviewKind(file.mimeType);
  const { requestDownload } = access;
  if (!kind) return;
  return {
    id: key,
    name: file.originalName,
    sizeBytes: file.sizeBytes,
    kind,
    async load(signal) {
      const { data, error, response: linkResponse } = await access.requestPreview(file.id, signal);
      if (!data) throw ApiHttpError.fromPayload(linkResponse, error);
      const response = await fetch(data.previewUrl, {
        signal,
        cache: "no-store",
        credentials: "omit",
      });
      if (!response.ok) throw await ApiHttpError.fromResponse(response);
      return response.blob();
    },
    download: requestDownload && (() => requestDownload(file.id)),
  };
}

export function localPreview(
  id: string,
  file: File,
  confirmedId?: number,
): PreviewSource | undefined {
  const kind = filePreviewKind(file.type);
  if (!kind) return;
  return {
    id,
    kind,
    name: file.name,
    sizeBytes: file.size,
    load: async () => file,
    download: confirmedId === undefined ? undefined : () => requestFileDownload(confirmedId),
  };
}

export function useFilePreview(sources: (PreviewSource | undefined)[]) {
  const [id, open] = useState<PreviewSource["id"]>();
  const allowed = useHasPermission(PERMISSIONS.SYSTEM_FILE_DOWNLOAD);
  const files = allowed ? sources.filter((source) => source !== undefined) : [];
  const index = files.findIndex((file) => file.id === id);
  const file = files[index];
  const previous = files[index - 1];
  const next = files[index + 1];
  return {
    open,
    canPreview: (key: PreviewSource["id"]) => files.some((item) => item.id === key),
    dialog: file && (
      <PreviewSession
        file={file}
        onClose={() => open(undefined)}
        onPrevious={previous && (() => open(previous.id))}
        onNext={next && (() => open(next.id))}
      />
    ),
  };
}

export function PreviewName({
  name,
  rowLabel = name,
  onClick,
}: {
  name: string;
  rowLabel?: string;
  onClick: () => void;
}) {
  const t = useTranslations("transfer");
  return (
    <Button
      type="button"
      size="xs"
      variant="link"
      title={name}
      className="h-auto max-w-full min-w-0 shrink justify-start border-0 p-0 text-start text-sm text-foreground underline-offset-4 hover:text-primary"
      aria-label={t("previewFile", { fileName: rowLabel })}
      onClick={onClick}
    >
      <span className="truncate">{name}</span>
    </Button>
  );
}

export function FileDetailPreview({ file }: { file: ApiComponents["schemas"]["FileDetail"] }) {
  const t = useTranslations("transfer");
  const allowed = useHasPermission(FILE_SELECTION_PERMISSIONS);
  const [open, setOpen] = useState(false);
  const source = allowed && file.canDownload && storedPreview(file);
  if (!source) return null;
  const inline = source.kind === "image";
  return (
    <>
      {!inline && (
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
          {t("preview")}
        </Button>
      )}
      {(inline || open) && (
        <PreviewSession
          file={source}
          inline={inline}
          open={open}
          onOpen={() => setOpen(true)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function PreviewSession({
  file,
  inline,
  open = true,
  onOpen,
  ...controls
}: {
  file: PreviewSource;
  inline?: boolean;
  open?: boolean;
  onOpen?: () => void;
} & Pick<FilePreviewProps, "onClose" | "onPrevious" | "onNext">) {
  const t = useTranslations("transfer");
  const labels = useUiLabels("filePreview", {});
  const { formatBytes } = useAdminFormat();
  const { download, pending } = useControlledDownload<string | number>();
  // Each open viewer owns its bytes. Do not reuse a signed response from a different
  // record, or keep it in the cache after the last visible preview closes.
  const instance = useId();
  const query = useQuery({
    ...useAttachmentQueryOptions(),
    queryKey: ["file-preview", instance, file.id],
    queryFn: ({ signal }) => file.load(signal),
    staleTime: Infinity,
  });
  const content = query.isFetching ? undefined : query.data;
  const [broken, setBroken] = useState<Blob>();
  const failed = query.isError || (!!content && broken === content);
  const error = query.isError ? formatApiErrorMessage(query.error, labels.error) : labels.error;
  const retry = () => void query.refetch();
  const request = file.download;
  return (
    <>
      {inline && (
        <div className="flex min-h-24 items-center justify-center overflow-hidden rounded-lg border bg-muted/40 text-sm">
          {failed ? (
            <div role="alert" className="flex items-center gap-2">
              {error}
              <Button type="button" variant="outline" size="sm" onClick={retry}>
                {labels.retry}
              </Button>
            </div>
          ) : content ? (
            <Button
              type="button"
              variant="ghost"
              aria-label={t("previewFile", { fileName: file.name })}
              className="h-auto w-full cursor-zoom-in p-0"
              onClick={onOpen}
            >
              <PreviewImage content={content} name={file.name} onError={() => setBroken(content)} />
            </Button>
          ) : (
            <output>{labels.loading}</output>
          )}
        </div>
      )}
      {open && (
        <FilePreview
          {...controls}
          kind={file.kind}
          name={file.name}
          size={formatBytes(file.sizeBytes)}
          content={content}
          failed={failed}
          labels={{ error }}
          onRetry={retry}
          downloading={pending}
          onDownload={request && (() => void download(file.id, request))}
        />
      )}
    </>
  );
}

export function PreviewImage({
  className = "max-h-[min(216px,30dvh)] w-full object-contain",
  content,
  name,
  onError,
}: {
  className?: string;
  content: Blob;
  name: string;
  onError: () => void;
}) {
  const attach = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image) return;
      const url = URL.createObjectURL(content);
      image.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [content],
  );
  return <img className={className} alt={name} ref={attach} onError={onError} />;
}
