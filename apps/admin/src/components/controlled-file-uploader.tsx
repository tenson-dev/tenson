import type { ApiComponents } from "@workspace/api-client";
import {
  type ClientUploadFileBizType,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  FILE_UPLOAD_ACCEPT_ATTRIBUTE,
  PERMISSIONS,
  validateUploadFileMeta,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import {
  FileInput,
  FileInputDropzone,
  FileInputItem,
  FileInputItemRemove,
  FileInputList,
  FileInputTrigger,
  formatFileSize,
} from "@workspace/ui/components/file-input";
import { useState } from "react";
import { toast } from "sonner";

import { apiFetchClient } from "../lib/api";
import { Can } from "./can";

export type UploadedFileItem = ApiComponents["schemas"]["FileItem"];

export interface DirectUploadTransport {
  putObject: (input: {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly file: File;
  }) => Promise<void>;
}

const defaultDirectUploadTransport: DirectUploadTransport = {
  async putObject({ url, headers, file }) {
    const response = await fetch(url, {
      method: "PUT",
      headers,
      body: file,
    });
    if (!response.ok) {
      throw new Error(`对象存储直传失败（HTTP ${response.status}）`);
    }
  },
};

function extractApiErrorMessage(error: unknown, fallback: string): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
  ) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export interface UploadControlledFileOptions {
  readonly file: File;
  readonly bizType?: ClientUploadFileBizType;
  readonly maxSizeBytes?: number;
  readonly api?: typeof apiFetchClient;
  readonly transport?: DirectUploadTransport;
}

/**
 * Executes the three-step private S3 upload protocol:
 * 1) Request short-lived presigned PUT URL from API
 * 2) Upload bytes directly to object storage via PUT
 * 3) Confirm metadata and HeadObject integrity with API
 */
export async function uploadControlledFile(
  options: UploadControlledFileOptions,
): Promise<UploadedFileItem> {
  const {
    file,
    bizType = FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
    maxSizeBytes = DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
    api = apiFetchClient,
    transport = defaultDirectUploadTransport,
  } = options;

  const metaCheck = validateUploadFileMeta({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    maxSizeBytes,
  });
  if (!metaCheck.ok) {
    throw new Error(metaCheck.reason);
  }

  const presignResult = await api.POST("/api/files/presign-upload", {
    body: {
      fileName: metaCheck.normalizedFileName,
      mimeType: metaCheck.normalizedMimeType,
      sizeBytes: file.size,
      bizType,
    },
  });
  if (presignResult.error || !presignResult.data) {
    throw new Error(extractApiErrorMessage(presignResult.error, "申请上传预签名链接失败"));
  }

  await transport.putObject({
    url: presignResult.data.uploadUrl,
    headers: presignResult.data.headers,
    file,
  });

  const confirmResult = await api.POST("/api/files/{id}/confirm", {
    params: { path: { id: presignResult.data.fileId } },
  });
  if (confirmResult.error || !confirmResult.data) {
    throw new Error(extractApiErrorMessage(confirmResult.error, "文件落盘确认失败"));
  }

  return confirmResult.data;
}

/**
 * Requests a short-lived controlled presigned GET URL from the API for a ready `sys_files` record.
 */
export async function requestControlledDownloadUrl(
  fileId: number,
  api: typeof apiFetchClient = apiFetchClient,
): Promise<ApiComponents["schemas"]["FileDownloadUrlResponse"]> {
  const result = await api.GET("/api/files/{id}/download-url", {
    params: { path: { id: fileId } },
  });
  if (result.error || !result.data) {
    throw new Error(extractApiErrorMessage(result.error, "获取受控下载链接失败"));
  }
  return result.data;
}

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
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [internalUploaded, setInternalUploaded] = useState<UploadedFileItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const items = uploadedFiles ?? internalUploaded;
  const maxMb = Math.round((maxSizeBytes / (1024 * 1024)) * 10) / 10;

  const handleUploadSelected = async () => {
    if (selectedFiles.length === 0 || uploading) return;
    setUploading(true);
    setErrorMessage(null);

    const remaining: File[] = [];
    for (const file of selectedFiles) {
      try {
        const confirmed = await uploadControlledFile({
          file,
          bizType,
          maxSizeBytes,
        });
        if (!uploadedFiles) {
          setInternalUploaded((prev) => [confirmed, ...prev]);
        }
        onUploaded?.(confirmed);
        toast.success(`文件「${confirmed.originalName}」已上传并确认落盘`);
      } catch (error) {
        remaining.push(file);
        const msg = extractApiErrorMessage(error, `上传「${file.name}」失败`);
        setErrorMessage(msg);
        toast.error(msg);
      }
    }

    setSelectedFiles(remaining);
    setUploading(false);
  };

  const handleDownload = async (file: UploadedFileItem) => {
    setDownloadingId(file.id);
    try {
      const data = await requestControlledDownloadUrl(file.id);
      window.open(data.downloadUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      toast.error(extractApiErrorMessage(error, "获取受控下载链接失败"));
    } finally {
      setDownloadingId(null);
    }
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
          <p className="text-muted-foreground">拖放文件至此处，支持私有对象存储直传</p>
          <p className="text-xs text-muted-foreground">
            单个文件最大 {maxMb} MB，后端自动校验 MIME 白名单与真实字节大小
          </p>
          <FileInputTrigger>选择文件</FileInputTrigger>
        </FileInputDropzone>

        <FileInputList aria-label="待上传文件列表">
          <FileInputItem>
            {({ file }) => (
              <>
                <span className="min-w-0 flex-1 truncate" title={file.name}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatFileSize(file.size, "zh-CN")}
                </span>
                <FileInputItemRemove aria-label={`移除待上传文件 ${file.name}`} />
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
            清空待传
          </Button>
          <Button
            disabled={uploading || disabled}
            onClick={() => {
              void handleUploadSelected();
            }}
            size="sm"
            type="button"
          >
            {uploading ? "直传并确认中..." : `开始上传（${selectedFiles.length}）`}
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
          <div className="text-xs font-medium text-muted-foreground">已确认落盘文件</div>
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
                    {formatFileSize(item.sizeBytes, "zh-CN")}
                  </span>
                  <DictBadge variant="success">已落盘</DictBadge>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Can permission={PERMISSIONS.SYSTEM_FILE_DOWNLOAD}>
                    <Button
                      disabled={downloadingId === item.id}
                      onClick={() => {
                        void handleDownload(item);
                      }}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      {downloadingId === item.id ? "签发中..." : "受控下载"}
                    </Button>
                  </Can>
                  <Button
                    onClick={() => handleRemoveUploaded(item.id)}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    移除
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
