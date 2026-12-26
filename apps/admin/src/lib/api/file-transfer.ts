import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents, ApiPaths } from "@tenson/api-client";
import {
  type ClientUploadFileBizType,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  ERROR_CODES,
  type ErrorResponse,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  MAX_EXPORT_SELECTED_IDS,
  type TranslateValidation,
  validateUploadFileMeta,
} from "@tenson/shared";
import { toast } from "@tenson/ui/components/toast";
import { parse as parseContentDisposition } from "content-disposition";
import { useCallback, useRef, useState } from "react";

import { getBrowserPresentation } from "../../i18n/browser-regional-preferences";
import { useIsMounted } from "../hooks/use-is-mounted";
import {
  type ApiFetchClient,
  createIdempotencyKeyTracker,
  createIdempotentApiClient,
} from "./api-action";
import { formatApiErrorMessage, formatResponseErrorMessage } from "./api-error";
import { apiFetchClient } from "./client";
import { type AppQueryKey, INVALIDATE_SCOPES, invalidateQueryScope } from "./query-keys";

export type UploadedFileItem = ApiComponents["schemas"]["FileItem"];
export type ControlledDownloadUrlPayload = Readonly<
  Pick<ApiComponents["schemas"]["FileDownloadUrlResponse"], "downloadUrl">
>;

/**
 * Parses an RFC 6266 / 5987 `Content-Disposition` header and extracts the downloaded filename.
 */
export function parseContentDispositionFileName(
  headerValue: string | null,
  fallback: string,
): string {
  if (!headerValue) {
    return fallback;
  }

  const parsed = parseContentDisposition(headerValue);
  const candidate = parsed.parameters.filename?.trim();
  return candidate && candidate.length > 0 ? candidate : fallback;
}

export function triggerBrowserDownload(url: string, fileName = ""): void {
  // 跨域文件由签名响应的 Content-Disposition 指定文件名。带 noopener 的 window.open
  // 正常下载也会返回 null，不能据此判断下载被拦截。
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  triggerBrowserDownload(url, fileName);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export interface FileTransferPorts {
  readonly api?: ApiFetchClient;
  readonly triggerBlobDownload?: (blob: Blob, fileName: string) => void;
  readonly notifySuccess?: (message: string) => void;
  readonly notifyInfo?: (message: string) => void;
  readonly notifyError?: (message: string) => void;
  readonly invalidateQueryKeys?: (keys: readonly AppQueryKey[]) => Promise<void>;
}

export type ExcelTemplatePath = Extract<keyof ApiPaths, `${string}/import/template`>;
type ExcelExportPath = {
  [P in keyof ApiPaths]: P extends `${string}/export`
    ? ApiPaths[P] extends { post: unknown }
      ? P
      : never
    : never;
}[keyof ApiPaths];
type ExcelExport = {
  [Path in ExcelExportPath]: {
    readonly url: Path;
    readonly exportBody: ApiPaths[Path]["post"]["requestBody"]["content"]["application/json"];
  };
}[ExcelExportPath];

export type ExecuteBinaryDownloadOptions = {
  readonly fallbackFileName: string;
  readonly errorPrefix: string;
  readonly successMessage?: (fileName: string) => string;
} & ({ readonly url: ExcelTemplatePath; readonly exportBody?: never } | ExcelExport);

function exportErrorMessage(status: number, error: ErrorResponse) {
  const { translate: t } = getBrowserPresentation();
  if (error.messageKey === "errors.exportQuotaExceeded") return t("transfer.exportQuota");
  if (status === 400 && error.code === ERROR_CODES.VALIDATION_ERROR) {
    if (error.messageKey === "errors.exportSelectionLimit") {
      return t("exports.selectionLimit", { maxSelectedIds: MAX_EXPORT_SELECTED_IDS });
    }
    if (error.messageKey === "errors.invalidInput") return t("exports.invalidRequest");
  }
  if (
    status === 409 &&
    error.code === ERROR_CODES.CONFLICT &&
    error.messageKey === "errors.exportSelectionChanged"
  ) {
    return t("exports.selectionChanged");
  }
  if (
    status === 403 &&
    error.code === ERROR_CODES.FORBIDDEN &&
    error.messageKey === "errors.forbidden"
  ) {
    return t("exports.forbidden");
  }
  return undefined;
}

export type BinaryDownloadOutcome =
  | { readonly kind: "downloaded"; readonly fileName: string }
  | { readonly kind: "async"; readonly totalRows: number; readonly fileName: string }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Executes a credentialed binary file download (Excel export, import template, etc.) with
 * optional `202` async Export Job handoff and localized network/HTTP error normalization.
 */
export async function executeBinaryDownload(
  options: ExecuteBinaryDownloadOptions,
  ports?: FileTransferPorts,
): Promise<BinaryDownloadOutcome> {
  const presentation = getBrowserPresentation();
  const { translate: t } = presentation;
  const api = ports?.api ?? apiFetchClient;
  const triggerBlob = ports?.triggerBlobDownload ?? triggerBrowserBlobDownload;
  const notifySuccess = ports?.notifySuccess ?? ((msg: string) => toast.success(msg));
  const notifyInfo = ports?.notifyInfo ?? ((msg: string) => toast.info(msg));
  const notifyError = ports?.notifyError ?? ((msg: string) => toast.error(msg));

  try {
    // Keep 200 XLSX and 202 JSON unread until we know which body to consume. The static
    // client handles identity, regional headers and JSON errors without an idempotency key.
    const { response, error } = options.exportBody
      ? await api.POST(options.url, { body: options.exportBody, parseAs: "stream" })
      : await api.GET(options.url, { parseAs: "stream" });

    if (!response.ok) {
      const errorMsg = formatResponseErrorMessage(
        response.status,
        error,
        options.errorPrefix,
        options.exportBody ? exportErrorMessage : undefined,
      );
      notifyError(errorMsg);
      return { kind: "failed", message: errorMsg };
    }

    if (options.exportBody && response.status === 202) {
      const { job } = (await response.json()) as ApiComponents["schemas"]["AcceptedExport"];
      const { totalRows, fileName } = job;
      try {
        await ports?.invalidateQueryKeys?.(INVALIDATE_SCOPES.exports);
      } catch {
        // 202 已表示任务持久化成功，导出中心刷新失败不能改变受理结果。
      }
      notifyInfo(t("exports.queuedWithCount", { count: totalRows }));
      return { kind: "async", totalRows, fileName };
    }

    const blob = await response.blob();
    const fileName = parseContentDispositionFileName(
      response.headers.get("content-disposition"),
      options.fallbackFileName,
    );
    triggerBlob(blob, fileName);
    notifySuccess(
      options.successMessage?.(fileName) ?? t("transfer.downloadStarted", { fileName }),
    );
    return { kind: "downloaded", fileName };
  } catch (error) {
    const message = formatApiErrorMessage(
      error,
      t("transfer.tryAgain", { message: options.errorPrefix }),
      presentation,
    );
    notifyError(message);
    return { kind: "failed", message };
  }
}

export interface ControlledDownloadResult {
  readonly data?: ControlledDownloadUrlPayload;
  readonly error?: unknown;
}

export async function executeControlledDownload(
  requestUrl: () => Promise<ControlledDownloadResult>,
  options: { readonly fallbackError?: string } = {},
  ports?: Pick<FileTransferPorts, "notifyError">,
): Promise<boolean> {
  const presentation = getBrowserPresentation();
  const { translate: t } = presentation;
  const fallbackError = options.fallbackError ?? t("transfer.downloadUrlFailed");
  const notifyError = ports?.notifyError ?? ((msg: string) => toast.error(msg));

  try {
    const { data, error } = await requestUrl();
    if (error || !data?.downloadUrl) {
      notifyError(formatApiErrorMessage(error, fallbackError, presentation));
      return false;
    }
    triggerBrowserDownload(data.downloadUrl);
    return true;
  } catch (error) {
    notifyError(formatApiErrorMessage(error, fallbackError, presentation));
    return false;
  }
}

export interface DirectUploadTransport {
  putObject: (input: {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly file: File;
  }) => Promise<void>;
}

// A 100% upload event only means the browser sent all bytes. Storage can
// still reject the PUT before the API can confirm the file.
export type DirectUploadProgress = number | "accepted" | "scanning";

export function progressUploadTransport(
  onProgress: (progress: DirectUploadProgress) => void,
  signal?: AbortSignal,
): DirectUploadTransport {
  const { translate: t } = getBrowserPresentation();
  return {
    putObject: ({ url, headers, file }) =>
      new Promise<void>((resolve, reject) => {
        signal?.throwIfAborted();
        const request = new XMLHttpRequest();
        const abort = () => request.abort();
        signal?.addEventListener("abort", abort, { once: true });
        request.onloadend = () => signal?.removeEventListener("abort", abort);
        request.upload.onprogress = ({ loaded }) =>
          onProgress(Math.floor((loaded / file.size) * 100));
        request.onerror = request.onabort = () =>
          reject(new Error(t("transfer.uploadInterrupted")));
        request.onload = () => {
          if (request.status >= 200 && request.status < 300) {
            onProgress("accepted");
            resolve();
          } else {
            reject(
              new Error(
                t("transfer.httpError", {
                  message: t("transfer.uploadBytesFailed"),
                  status: request.status,
                }),
              ),
            );
          }
        };
        request.open("PUT", url);
        for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
        request.send(file);
      }),
  };
}

function defaultDirectUploadTransport(
  presentation: ReturnType<typeof getBrowserPresentation>,
): DirectUploadTransport {
  const { translate: t } = presentation;
  return {
    async putObject({ url, headers, file }) {
      let response: Response;
      try {
        response = await fetch(url, {
          method: "PUT",
          headers,
          body: file,
        });
      } catch (error) {
        throw new Error(
          formatApiErrorMessage(error, t("transfer.uploadBytesFailed"), presentation),
        );
      }
      if (!response.ok) {
        throw new Error(
          t("transfer.httpError", {
            message: t("transfer.uploadBytesFailed"),
            status: response.status,
          }),
        );
      }
    },
  };
}

export interface UploadControlledFileOptions {
  readonly file: File;
  readonly onScanning?: () => void;
  readonly translateValidation: TranslateValidation;
  readonly bizType?: ClientUploadFileBizType;
  readonly maxSizeBytes?: number;
  readonly api?: ApiFetchClient;
  readonly transport?: DirectUploadTransport;
}

/**
 * Executes the three-step private S3 upload protocol:
 * 1) Request short-lived presigned PUT URL from API (with `Idempotency-Key` when using default client)
 * 2) Upload bytes directly to object storage via PUT
 * 3) Confirm content and wait for the API to release the file
 */
export async function uploadControlledFile(
  options: UploadControlledFileOptions,
): Promise<UploadedFileItem> {
  const {
    file,
    translateValidation,
    bizType = FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
    maxSizeBytes = DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
    api = createIdempotentApiClient(createIdempotencyKeyTracker()),
    transport,
  } = options;

  const metaCheck = validateUploadFileMeta({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    maxSizeBytes,
  });
  if (!metaCheck.ok) {
    throw new Error(translateValidation(metaCheck.messageKey, metaCheck.messageParams));
  }

  const presentation = getBrowserPresentation();
  const { translate: t } = presentation;
  const uploadLinkError = t("transfer.uploadLinkFailed");

  let presignResult: Awaited<ReturnType<ApiFetchClient["POST"]>>;
  try {
    presignResult = await api.POST("/api/files/presign-upload", {
      body: {
        fileName: metaCheck.normalizedFileName,
        mimeType: metaCheck.normalizedMimeType,
        sizeBytes: file.size,
        bizType,
      },
    });
  } catch (error) {
    throw new Error(formatApiErrorMessage(error, uploadLinkError, presentation));
  }
  if (presignResult.error || !presignResult.data) {
    throw new Error(formatApiErrorMessage(presignResult.error, uploadLinkError, presentation));
  }

  await (transport ?? defaultDirectUploadTransport(presentation)).putObject({
    url: presignResult.data.uploadUrl,
    headers: presignResult.data.headers,
    file,
  });

  return confirmControlledUpload(presignResult.data.fileId, api, options.onScanning);
}

// A lost confirmation can hide a permanent standalone file. For a Business Attachment,
// retry the PUT until the client has seen PENDING_SCAN and can resume confirmation.
export async function uploadQueuedFile({
  confirmationId,
  ...options
}: UploadControlledFileOptions & { confirmationId?: number }) {
  let reuseReservation =
    confirmationId !== undefined || options.bizType === FILE_BIZ_TYPES.STANDALONE;
  function onScanning() {
    reuseReservation = true;
    options.onScanning?.();
  }
  try {
    const confirmed =
      confirmationId === undefined
        ? await uploadControlledFile({ ...options, onScanning })
        : await confirmControlledUpload(confirmationId, options.api, onScanning);
    return { ok: true as const, confirmed };
  } catch (error) {
    return {
      ok: false as const,
      error,
      confirmationId:
        reuseReservation && error instanceof UploadConfirmationError ? error.fileId : undefined,
    };
  }
}

class UploadConfirmationError extends Error {
  constructor(
    readonly fileId: number,
    message: string,
  ) {
    super(message);
  }
}

const rejectedUploadKeys = new Set([
  "errors.uploadedFileMissing",
  "errors.uploadedFileSizeLimit",
  "errors.uploadedFileSizeMismatch",
  "errors.uploadedFileTypeMismatch",
]);

export async function confirmControlledUpload(
  fileId: number,
  api: ApiFetchClient = createIdempotentApiClient(createIdempotencyKeyTracker()),
  onScanning?: () => void,
): Promise<UploadedFileItem> {
  const presentation = getBrowserPresentation();
  const uploadConfirmationError = presentation.translate("transfer.uploadConfirmationFailed");
  const params = { path: { id: fileId } };
  // Poll read-only status so waiting for a scan does not replay the confirmation or its audit entry.
  for (let attempt = 0; attempt <= 30; attempt++) {
    if (attempt > 0) await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    let result;
    try {
      result =
        attempt === 0
          ? await api.POST("/api/files/{id}/confirm", { params })
          : await api.GET("/api/files/{id}/upload-status", { params });
    } catch (error) {
      throw new UploadConfirmationError(
        fileId,
        formatApiErrorMessage(error, uploadConfirmationError, presentation),
      );
    }
    if (result.error || !result.data) {
      const key = result.error?.messageKey;
      const message =
        key === "errors.storageQuotaExceeded"
          ? presentation.translate("transfer.storageQuota")
          : formatApiErrorMessage(result.error, uploadConfirmationError, presentation);
      if (key && (rejectedUploadKeys.has(key) || key === "errors.uploadQuarantined")) {
        throw new Error(message);
      }
      throw new UploadConfirmationError(fileId, message);
    }
    if (result.data.status === FILE_STATUSES.READY) return result.data;
    if (result.data.status !== FILE_STATUSES.PENDING_SCAN) {
      throw new UploadConfirmationError(fileId, uploadConfirmationError);
    }
    if (attempt === 0) onScanning?.();
  }
  throw new UploadConfirmationError(fileId, presentation.translate("transfer.scanPending"));
}

/**
 * Requests a short-lived controlled presigned GET URL from the API for a ready `sys_files` record.
 */
export async function requestControlledDownloadUrl(
  fileId: number,
  api: ApiFetchClient = apiFetchClient,
): Promise<ApiComponents["schemas"]["FileDownloadUrlResponse"]> {
  const result = await api.GET("/api/files/{id}/download-url", {
    params: { path: { id: fileId } },
  });
  if (result.error || !result.data) {
    const presentation = getBrowserPresentation();
    const { translate: t } = presentation;
    throw new Error(
      formatApiErrorMessage(result.error, t("transfer.downloadUrlFailed"), presentation),
    );
  }
  return result.data;
}

export async function requestFileDownload(fileId: number): Promise<ControlledDownloadResult> {
  return { data: await requestControlledDownloadUrl(fileId) };
}

export interface UploadBatchResult {
  readonly uploaded: UploadedFileItem[];
  readonly remaining: File[];
  readonly lastError: string | null;
}

/**
 * Uploads a batch of selected files sequentially, reporting per-file progress and returning
 * any failed files so the user can retry without losing remaining selections.
 */
export async function executeControlledUploadBatch(
  files: readonly File[],
  options: {
    readonly translateValidation: TranslateValidation;
    readonly bizType?: ClientUploadFileBizType;
    readonly maxSizeBytes?: number;
    readonly api?: ApiFetchClient;
    readonly transport?: DirectUploadTransport;
    readonly onFileUploaded?: (item: UploadedFileItem) => void;
    readonly notifySuccess?: (message: string) => void;
    readonly notifyError?: (message: string) => void;
  },
): Promise<UploadBatchResult> {
  const presentation = getBrowserPresentation();
  const { translate: t } = presentation;
  const notifySuccess = options.notifySuccess ?? ((msg: string) => toast.success(msg));
  const notifyError = options.notifyError ?? ((msg: string) => toast.error(msg));
  const uploaded: UploadedFileItem[] = [];
  const remaining: File[] = [];
  let lastError: string | null = null;

  for (const file of files) {
    try {
      const confirmed = await uploadControlledFile({
        file,
        translateValidation: options.translateValidation,
        bizType: options.bizType,
        maxSizeBytes: options.maxSizeBytes,
        api: options.api,
        transport: options.transport,
      });
      uploaded.push(confirmed);
      options.onFileUploaded?.(confirmed);
      notifySuccess(t("transfer.uploadedWithName", { fileName: confirmed.originalName }));
    } catch (error) {
      remaining.push(file);
      const msg = formatApiErrorMessage(
        error,
        t("transfer.uploadFailedWithName", { fileName: file.name }),
        presentation,
      );
      lastError = msg;
      notifyError(msg);
    }
  }

  return { uploaded, remaining, lastError };
}

function useDownloadTask<TKey extends string | number, TResult>(duplicateResult: TResult) {
  const [activeKey, setActiveKey] = useState<TKey | null>(null);
  const isMounted = useIsMounted();
  // React 提交 pending 前可能再次点击，必须同步占用下载入口。
  const busy = useRef(false);

  const run = useCallback(
    async (key: TKey, task: () => Promise<TResult>) => {
      if (busy.current) return duplicateResult;
      busy.current = true;
      setActiveKey(key);
      try {
        return await task();
      } finally {
        busy.current = false;
        if (isMounted()) setActiveKey(null);
      }
    },
    [duplicateResult, isMounted],
  );

  return { activeKey, run };
}

export function useBinaryDownload() {
  const queryClient = useQueryClient();
  const { activeKey, run } = useDownloadTask<string, BinaryDownloadOutcome | null>(null);
  const download = useCallback(
    (options: ExecuteBinaryDownloadOptions) =>
      run(options.url, () =>
        executeBinaryDownload(options, {
          invalidateQueryKeys: async (keys) => {
            await invalidateQueryScope(queryClient, keys);
          },
        }),
      ),
    [queryClient, run],
  );

  return { pending: activeKey !== null, download };
}

export function useControlledDownload<TKey extends string | number = number>() {
  const { activeKey, run } = useDownloadTask<TKey, boolean>(false);
  const download = useCallback(
    (
      key: TKey,
      requestUrl: () => Promise<ControlledDownloadResult>,
      options?: Parameters<typeof executeControlledDownload>[1],
    ) => run(key, () => executeControlledDownload(requestUrl, options)),
    [run],
  );

  return {
    activeKey,
    pending: activeKey !== null,
    isDownloading: (key: TKey) => activeKey === key,
    download,
  };
}
