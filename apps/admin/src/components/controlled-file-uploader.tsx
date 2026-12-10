import {
  type ClientUploadFileBizType,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  FILE_UPLOAD_ACCEPT_ATTRIBUTE,
  PERMISSIONS,
} from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import {
  FileInput,
  FileInputDropzone,
  FileInputItem,
  FileInputItemRemove,
  FileInputList,
  FileInputTrigger,
} from "@workspace/ui/components/file-input";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { apiFetchClient } from "../lib/api";
import {
  type DirectUploadTransport,
  executeControlledUploadBatch,
  requestControlledDownloadUrl,
  uploadControlledFile,
  type UploadControlledFileOptions,
  type UploadedFileItem,
  useControlledDownload,
} from "../lib/file-transfer";
import { useAdminFormat } from "../lib/format";
import { Can } from "./can";

export {
  type DirectUploadTransport,
  requestControlledDownloadUrl,
  uploadControlledFile,
  type UploadControlledFileOptions,
  type UploadedFileItem,
};

export interface ControlledFileUploaderProps {
  readonly bizType?: ClientUploadFileBizType;
  readonly multiple?: boolean;
  readonly maxSizeBytes?: number;
  readonly uploadedFiles?: readonly UploadedFileItem[];
  readonly onUploaded?: (file: UploadedFileItem) => void;
  readonly onRemoveUploaded?: (fileId: number) => void;
  readonly disabled?: boolean;
}

export function ControlledFileUploader({
  bizType = FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
  multiple = false,
  maxSizeBytes = DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  uploadedFiles,
  onUploaded,
  onRemoveUploaded,
  disabled = false,
}: ControlledFileUploaderProps) {
  const { formatBytes } = useAdminFormat();
  const t = useTranslations("transfer");
  const translateValidation = useTranslations();
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [internalUploaded, setInternalUploaded] = useState<UploadedFileItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const uploadingRef = useRef(false);
  const mountedRef = useRef(true);
  const controlledDownload = useControlledDownload<number>();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const items = uploadedFiles ?? internalUploaded;
  const maxMb = Math.round((maxSizeBytes / (1024 * 1024)) * 10) / 10;

  const handleUploadSelected = async () => {
    if (selectedFiles.length === 0 || uploadingRef.current) return;
    uploadingRef.current = true;
    setUploading(true);
    setErrorMessage(null);

    try {
      const result = await executeControlledUploadBatch(selectedFiles, {
        bizType,
        translateValidation,
        maxSizeBytes,
        onFileUploaded: (confirmed) => {
          if (!mountedRef.current) return;
          if (!uploadedFiles) {
            setInternalUploaded((prev) => [confirmed, ...prev]);
          }
          onUploaded?.(confirmed);
        },
      });
      if (!mountedRef.current) return;
      setSelectedFiles(result.remaining);
      setErrorMessage(result.lastError);
    } finally {
      uploadingRef.current = false;
      if (mountedRef.current) {
        setUploading(false);
      }
    }
  };

  const handleDownload = async (file: UploadedFileItem) => {
    await controlledDownload.download(file.id, () =>
      apiFetchClient.GET("/api/files/{id}/download-url", {
        params: { path: { id: file.id } },
      }),
    );
  };

  const handleRemoveUploaded = (fileId: number) => {
    if (!uploadedFiles) {
      setInternalUploaded((prev) => prev.filter((item) => item.id !== fileId));
    }
    onRemoveUploaded?.(fileId);
  };

  return (
    <div className="space-y-3">
      <FileInput
        accept={FILE_UPLOAD_ACCEPT_ATTRIBUTE}
        disabled={disabled || uploading}
        maxSize={maxSizeBytes}
        multiple={multiple}
        onValueChange={(nextFiles) => {
          setErrorMessage(null);
          setSelectedFiles(nextFiles);
        }}
        value={selectedFiles}
      >
        <FileInputDropzone>
          <p className="text-muted-foreground">{t("dropFiles")}</p>
          <p className="text-xs text-muted-foreground">{t("maxSize", { size: maxMb })}</p>
          <FileInputTrigger>{t("chooseFiles")}</FileInputTrigger>
        </FileInputDropzone>

        <FileInputList aria-label={t("queuedFiles")}>
          <FileInputItem>
            {({ file }) => (
              <>
                <span className="min-w-0 flex-1 truncate" title={file.name}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatBytes(file.size)}
                </span>
                <FileInputItemRemove aria-label={t("removeQueued", { fileName: file.name })} />
              </>
            )}
          </FileInputItem>
        </FileInputList>
      </FileInput>

      {selectedFiles.length > 0 ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            disabled={uploading}
            onClick={() => setSelectedFiles([])}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("clearQueue")}
          </Button>
          <Button
            disabled={uploading || disabled}
            onClick={() => {
              void handleUploadSelected();
            }}
            size="sm"
            type="button"
          >
            {uploading ? t("uploading") : t("startUpload", { count: selectedFiles.length })}
          </Button>
        </div>
      ) : null}

      {errorMessage ? (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      {items.length > 0 ? (
        <div className="space-y-1.5 rounded-xl border bg-muted/20 p-3">
          <div className="text-xs font-medium text-muted-foreground">{t("uploadedFiles")}</div>
          <div className="space-y-1.5">
            {items.map((item) => (
              <div
                className="flex items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2 text-xs"
                key={item.id}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium" title={item.originalName}>
                    {item.originalName}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {formatBytes(item.sizeBytes)}
                  </span>
                  <DictBadge variant="success">{t("uploaded")}</DictBadge>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Can permission={PERMISSIONS.SYSTEM_FILE_DOWNLOAD}>
                    <Button
                      disabled={controlledDownload.pending}
                      onClick={() => {
                        void handleDownload(item);
                      }}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      {controlledDownload.isDownloading(item.id)
                        ? t("gettingDownloadLink")
                        : t("controlledDownload")}
                    </Button>
                  </Can>
                  <Button
                    onClick={() => handleRemoveUploaded(item.id)}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    {t("remove")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
