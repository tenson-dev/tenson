import { CloudUploadIcon, InformationCircleIcon, Undo02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@workspace/api-client";
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  PERMISSIONS,
  validateUploadFileMeta,
} from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { Button } from "@workspace/ui/components/button";
import {
  FileInput,
  FileInputDropzone,
  FileInputTrigger,
  type FileRejection,
} from "@workspace/ui/components/file-input";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { formatApiErrorMessage } from "../lib/api-error";
import {
  requestFileDownload,
  uploadControlledFile,
  useControlledDownload,
  type ControlledDownloadResult,
  type UploadedFileItem,
} from "../lib/file-transfer";
import { useAdminFormat } from "../lib/format";
import { Can } from "./can";

interface AttachmentOptions {
  readonly saved?: {
    readonly files: readonly ApiComponents["schemas"]["AttachmentItem"][];
    readonly requestDownload: (fileId: number) => Promise<ControlledDownloadResult>;
  };
  readonly maxFiles: number;
  readonly allowedExtensions?: readonly string[];
  readonly maxSizeBytes?: number;
}

type Candidate = { id: number; file: File } & (
  | { status: "queued" }
  | { status: "uploading"; pending: Promise<void> }
  | { status: "uploaded"; confirmed: UploadedFileItem }
  | { status: "failed"; error: string }
);

export function useAttachmentField({
  saved: initial,
  maxFiles,
  allowedExtensions,
  maxSizeBytes = DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
}: AttachmentOptions) {
  const sizeLimit = Math.min(maxSizeBytes, DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES);
  const extensions: readonly string[] = ALLOWED_UPLOAD_EXTENSIONS.filter(
    (ext) => !allowedExtensions || allowedExtensions.includes(ext),
  );
  const t = useTranslations("transfer");
  const translateValidation = useTranslations();
  // A background refresh must not overwrite the selection in an open edit dialog.
  const [saved] = useState(initial);
  const [removed, setRemoved] = useState<number[]>([]);
  const retained = saved?.files.filter((file) => !removed.includes(file.id)) ?? [];
  const [items, setItems] = useState<Candidate[]>([]);
  const nextId = useRef(0);
  // Saving can join a transfer started by a previous render. Only the current
  // selection counts, even when the confirmation arrives after a removal.
  const live = useRef(items);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function update(next: Candidate[]) {
    live.current = next;
    setItems(next);
  }

  function select(files: File[]) {
    // FileInput only publishes accepted selections. Invalid replacements keep the original.
    if (maxFiles === 1 && files.length && saved) setRemoved(saved.files.map((file) => file.id));
    update(
      files.map(
        (file) =>
          live.current.find((item) => item.file === file) ?? {
            id: nextId.current++,
            file,
            status: "queued",
          },
      ),
    );
  }

  function remove(id: number) {
    update(live.current.filter((item) => item.id !== id));
  }

  function finish(next: Candidate) {
    const index = live.current.findIndex((item) => item.id === next.id);
    if (mounted.current && index !== -1) update(live.current.with(index, next));
  }

  function upload({ file, id }: Candidate): Candidate {
    const pending = uploadControlledFile({
      file,
      translateValidation,
      maxSizeBytes: sizeLimit,
    }).then(
      (confirmed) => finish({ file, id, status: "uploaded", confirmed }),
      (error) =>
        finish({
          file,
          id,
          status: "failed",
          error: formatApiErrorMessage(error, t("uploadFailedWithName", { fileName: file.name })),
        }),
    );
    return { file, id, status: "uploading", pending };
  }

  function start() {
    if (live.current.some((item) => item.status === "queued")) {
      update(live.current.map((item) => (item.status === "queued" ? upload(item) : item)));
    }
  }

  function retry(id: number) {
    update(
      live.current.map((item) =>
        item.id === id && item.status === "failed" ? upload(item) : item,
      ),
    );
  }

  async function prepare(): Promise<number[] | null> {
    start();
    await Promise.all(
      live.current.filter((item) => item.status === "uploading").map((item) => item.pending),
    );
    if (!mounted.current) return null;
    const ids = retained.map((file) => file.id);
    for (const item of live.current) {
      if (item.status !== "uploaded") return null;
      ids.push(item.confirmed.id);
    }
    return ids;
  }

  function validate(file: File) {
    const result = validateUploadFileMeta({
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      maxSizeBytes: sizeLimit,
    });
    if (!result.ok) return translateValidation(result.messageKey, result.messageParams);
    if (!extensions.includes(result.extension)) return "file-type";
  }
  return {
    saved,
    removed,
    // 失败项不计入保存数量，但仍为重试保留位置，避免撤销后超限。
    count: retained.length + items.filter((item) => item.status !== "failed").length,
    atCapacity: retained.length + items.length >= maxFiles,
    changed: removed.length > 0 || items.length > 0,
    candidateLimit: maxFiles === 1 ? 1 : maxFiles - retained.length,
    toggleRemoval(id: number) {
      setRemoved(
        removed.includes(id) ? removed.filter((current) => current !== id) : [...removed, id],
      );
    },
    items,
    maxFiles,
    extensions,
    sizeLimit,
    validate,
    select,
    remove,
    start,
    retry,
    prepare,
  };
}

export function AttachmentDownload({
  file,
  requestDownload,
}: {
  file: Pick<UploadedFileItem, "id" | "originalName">;
  requestDownload: (fileId: number) => Promise<ControlledDownloadResult>;
}) {
  const t = useTranslations("transfer");
  const { download, pending } = useControlledDownload();
  return (
    <Can permission={PERMISSIONS.SYSTEM_FILE_DOWNLOAD}>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-label={t("downloadFile", { fileName: file.originalName })}
        disabled={pending}
        onClick={() => void download(file.id, () => requestDownload(file.id))}
      >
        {pending ? t("gettingDownloadLink") : t("download")}
      </Button>
    </Can>
  );
}

const statusVariants = {
  queued: "secondary",
  uploading: "info",
  uploaded: "success",
  failed: "destructive",
} as const;

export function AttachmentField({
  field,
  disabled,
}: {
  field: ReturnType<typeof useAttachmentField>;
  disabled?: boolean;
}) {
  const t = useTranslations("transfer");
  const { formatBytes } = useAdminFormat();
  const [rejected, setRejected] = useState<FileRejection[]>([]);
  const size = formatBytes(field.sizeLimit);
  const formats = field.extensions.join(", ");
  function rejectionMessage(reason: string) {
    if (reason === "file-too-large") return t("sizeLimit", { size });
    if (reason === "file-type") return t("unsupportedFormat");
    if (reason === "too-many-files") return t("countLimit", { count: field.maxFiles });
    return reason;
  }
  const { saved } = field;
  const queued = field.items.filter((item) => item.status === "queued").length;
  return (
    <div className="min-w-0 space-y-2">
      <Can permission={PERMISSIONS.SYSTEM_FILE_UPLOAD}>
        <FileInput
          aria-label={t("chooseFiles")}
          announcement={() => null}
          disabled={disabled}
          accept={field.extensions.join(",")}
          maxSize={field.sizeLimit}
          onReject={setRejected}
          validate={field.validate}
          value={field.items.map((item) => item.file)}
          maxFiles={field.candidateLimit}
          multiple={field.maxFiles > 1}
          onValueChange={(files) => {
            setRejected([]);
            field.select(files);
          }}
        >
          <FileInputDropzone>
            <HugeiconsIcon aria-hidden="true" icon={CloudUploadIcon} size={32} />
            <div>
              {t("dropFiles")}{" "}
              <FileInputTrigger className="h-auto border-0 bg-transparent p-0 font-medium underline underline-offset-4 shadow-none">
                {t("chooseFiles")}
              </FileInputTrigger>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("attachmentLimits", { formats, size })}
            </p>
          </FileInputDropzone>
        </FileInput>
      </Can>
      {rejected.length > 0 && (
        <p className="text-xs wrap-anywhere whitespace-pre-line text-destructive" role="alert">
          {rejected
            .map(({ file, reasons }) =>
              t("rejection", { fileName: file.name, reason: rejectionMessage(reasons[0]!) }),
            )
            .join("\n")}
        </p>
      )}
      <ul aria-live="polite" aria-label={t("attachmentFiles")} className="divide-y">
        {saved?.files.map((file) => {
          const removing = field.removed.includes(file.id);
          const name = { fileName: file.originalName };
          const atLimit = removing && field.atCapacity;
          return (
            <li key={`saved-${file.id}`} className="flex items-center gap-2 py-2 text-sm">
              <FileTypeIcon fileName={file.originalName} size={32} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate font-medium" title={file.originalName}>
                    {removing ? (
                      <s className="text-muted-foreground">{file.originalName}</s>
                    ) : (
                      file.originalName
                    )}
                  </span>
                  <DictBadge variant={removing ? "warning" : "secondary"}>
                    {t(removing ? "pendingRemoval" : "saved")}
                  </DictBadge>
                </div>
                <p className="text-xs text-muted-foreground">{formatBytes(file.sizeBytes)}</p>
              </div>
              <AttachmentDownload file={file} requestDownload={saved.requestDownload} />
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled || atLimit}
                title={atLimit ? t("countLimit", { count: field.maxFiles }) : undefined}
                aria-label={t(removing ? "undoRemoval" : "removeFile", name)}
                onClick={() => {
                  setRejected([]);
                  field.toggleRemoval(file.id);
                }}
              >
                {removing && <HugeiconsIcon icon={Undo02Icon} size={14} aria-hidden="true" />}
                {t(removing ? "undo" : "remove")}
              </Button>
            </li>
          );
        })}
        {field.items.map((item) => {
          const { id, file, status } = item;
          return (
            <li key={id} className="flex items-center gap-2 py-2 text-sm">
              <FileTypeIcon fileName={file.name} size={32} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium" title={file.name}>
                    {file.name}
                  </span>
                  <DictBadge variant={statusVariants[status]}>{t(status)}</DictBadge>
                </div>
                <p className="text-xs text-muted-foreground">{formatBytes(file.size)}</p>
                {item.status === "failed" && (
                  <p role="alert" className="text-xs wrap-anywhere text-destructive">
                    {item.error}
                  </p>
                )}
              </div>
              {item.status === "uploaded" && (
                <AttachmentDownload file={item.confirmed} requestDownload={requestFileDownload} />
              )}
              {item.status === "failed" && (
                <Can permission={PERMISSIONS.SYSTEM_FILE_UPLOAD}>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    aria-label={t("retryFile", { fileName: file.name })}
                    onClick={() => field.retry(id)}
                  >
                    {t("retry")}
                  </Button>
                </Can>
              )}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-label={t("removeFile", { fileName: file.name })}
                onClick={() => {
                  setRejected([]);
                  field.remove(id);
                }}
              >
                {t("remove")}
              </Button>
            </li>
          );
        })}
      </ul>
      {field.removed.length > 0 && (
        <output className="flex items-start gap-2 text-xs text-muted-foreground">
          <HugeiconsIcon
            icon={InformationCircleIcon}
            size={16}
            className="shrink-0"
            aria-hidden="true"
          />
          {t("removalHint")}
        </output>
      )}
      {queued > 0 && (
        <Can permission={PERMISSIONS.SYSTEM_FILE_UPLOAD}>
          <div className="flex justify-end">
            <Button type="button" size="sm" disabled={disabled} onClick={field.start}>
              {t("startUpload", { count: queued })}
            </Button>
          </div>
        </Can>
      )}
    </div>
  );
}
