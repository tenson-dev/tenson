import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import {
  type ClientUploadFileBizType,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  type TranslateValidation,
  validateUploadFileMeta,
} from "@workspace/shared";
import { toast } from "@workspace/ui/components/toast";
import { parse as parseContentDisposition } from "content-disposition";
import { useCallback, useEffect, useRef, useState } from "react";

import { getBrowserApiHeaders, getBrowserPresentation } from "../i18n/browser-regional-preferences";
import { apiFetchClient } from "./api";
import {
  type ApiFetchClient,
  createIdempotencyKeyTracker,
  createIdempotentApiClient,
} from "./api-action";
import { formatApiErrorMessage, readResponseErrorMessage } from "./api-error";
import { type AppQueryKey, INVALIDATE_SCOPES, invalidateQueryScope } from "./query-keys";

export type UploadedFileItem = ApiComponents["schemas"]["FileItem"];
export type ControlledDownloadUrlPayload = {
  readonly downloadUrl: string;
};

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

/**
 * Serializes defined primitive query parameters into a `?key=value` suffix (or empty string).
 */
export function buildQueryString(
  params: Readonly<Record<string, string | number | boolean | null | undefined>>,
): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const str = String(value).trim();
    if (str.length === 0) continue;
    searchParams.set(key, str);
  }
  const encoded = searchParams.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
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
  readonly fetch?: typeof fetch;
  readonly triggerBlobDownload?: (blob: Blob, fileName: string) => void;
  readonly notifySuccess?: (message: string) => void;
  readonly notifyInfo?: (message: string) => void;
  readonly notifyError?: (message: string) => void;
  readonly invalidateQueryKeys?: (keys: readonly AppQueryKey[]) => Promise<void>;
}

export interface ExecuteBinaryDownloadOptions {
  readonly url: string;
  readonly query?: Readonly<Record<string, string | number | boolean | null | undefined>>;
  readonly fallbackFileName: string;
  readonly errorPrefix: string;
  readonly successMessage?: (fileName: string) => string;
  /**
   * When enabled, handles HTTP `202 Accepted` async Export Job handoffs by invalidating
   * `INVALIDATE_SCOPES.exports` and showing an informational notification.
   */
  readonly supportAsyncExport?: boolean;
  readonly asyncInvalidateKeys?: readonly AppQueryKey[];
}

export type BinaryDownloadOutcome =
  | { readonly kind: "downloaded"; readonly fileName: string }
  | { readonly kind: "async"; readonly totalRows?: number; readonly fileName?: string }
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
  const fetchFn =
    ports?.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const triggerBlob = ports?.triggerBlobDownload ?? triggerBrowserBlobDownload;
  const notifySuccess = ports?.notifySuccess ?? ((msg: string) => toast.success(msg));
  const notifyInfo = ports?.notifyInfo ?? ((msg: string) => toast.info(msg));
  const notifyError = ports?.notifyError ?? ((msg: string) => toast.error(msg));

  const requestUrl = options.query
    ? `${options.url}${buildQueryString(options.query)}`
    : options.url;

  try {
    const response = await fetchFn(requestUrl, {
      method: "GET",
      credentials: "include",
      headers: getBrowserApiHeaders(),
    });

    if (!response.ok) {
      const errorMsg = await readResponseErrorMessage(response, options.errorPrefix);
      notifyError(errorMsg);
      return { kind: "failed", message: errorMsg };
    }

    if (options.supportAsyncExport && response.status === 202) {
      let totalRows: number | undefined;
      let fileName: string | undefined;
      try {
        const payload = (await response.json()) as {
          job?: { totalRows?: unknown; fileName?: unknown };
        };
        if (typeof payload?.job?.totalRows === "number") {
          totalRows = payload.job.totalRows;
        }
        if (typeof payload?.job?.fileName === "string") {
          fileName = payload.job.fileName;
        }
      } catch {
        // Ignore malformed JSON body.
      }
      const invalidateKeys = options.asyncInvalidateKeys ?? INVALIDATE_SCOPES.exports;
      if (ports?.invalidateQueryKeys && invalidateKeys.length > 0) {
        try {
          await ports.invalidateQueryKeys(invalidateKeys);
        } catch {
          // Export job already queued (HTTP 202); avoid misreporting failure on query refetch error.
        }
      }
      notifyInfo(
        totalRows === undefined
          ? t("exports.queued")
          : t("exports.queuedWithCount", { count: totalRows }),
      );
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
export type DirectUploadProgress = number | "accepted";

export function progressUploadTransport(
  onProgress: (progress: DirectUploadProgress) => void,
): DirectUploadTransport {
  const { translate: t } = getBrowserPresentation();
  return {
    putObject: ({ url, headers, file }) =>
      new Promise<void>((resolve, reject) => {
        const request = new XMLHttpRequest();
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
 * 3) Confirm metadata and HeadObject integrity with API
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

  return confirmControlledUpload(presignResult.data.fileId, api);
}

export class UploadConfirmationError extends Error {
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
): Promise<UploadedFileItem> {
  const presentation = getBrowserPresentation();
  const uploadConfirmationError = presentation.translate("transfer.uploadConfirmationFailed");
  let confirmResult: Awaited<ReturnType<ApiFetchClient["POST"]>>;
  try {
    confirmResult = await api.POST("/api/files/{id}/confirm", {
      params: { path: { id: fileId } },
    });
  } catch (error) {
    throw new UploadConfirmationError(
      fileId,
      formatApiErrorMessage(error, uploadConfirmationError, presentation),
    );
  }
  if (confirmResult.error || !confirmResult.data) {
    const message = formatApiErrorMessage(
      confirmResult.error,
      uploadConfirmationError,
      presentation,
    );
    // Only a definitive object rejection requires another PUT. An ambiguous
    // response may hide an already committed original, so retain its ID.
    const key = confirmResult.error?.messageKey;
    if (confirmResult.response.status === 400 && key && rejectedUploadKeys.has(key)) {
      throw new Error(message);
    }
    throw new UploadConfirmationError(fileId, message);
  }

  return confirmResult.data;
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

/**
 * React hook wrapping `executeBinaryDownload` with a synchronous re-entrancy ref lock,
 * `mountedRef` safety, and automatic TanStack Query cache invalidation on `202` async handoffs.
 */
export function useBinaryDownload() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const download = useCallback(
    async (options: ExecuteBinaryDownloadOptions): Promise<BinaryDownloadOutcome | null> => {
      if (busyRef.current) {
        return null;
      }
      busyRef.current = true;
      setPending(true);
      try {
        return await executeBinaryDownload(options, {
          invalidateQueryKeys: async (keys) => {
            await invalidateQueryScope(queryClient, keys);
          },
        });
      } finally {
        busyRef.current = false;
        if (mountedRef.current) {
          setPending(false);
        }
      }
    },
    [queryClient],
  );

  return { pending, download };
}

/**
 * React hook wrapping `executeControlledDownload` with a keyed synchronous concurrency lock
 * and `mountedRef` guard.
 */
export function useControlledDownload<TKey extends string | number = number>() {
  const [activeKey, setActiveKey] = useState<TKey | null>(null);
  const activeKeyRef = useRef<TKey | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const download = useCallback(
    async (
      key: TKey,
      requestUrl: () => Promise<ControlledDownloadResult>,
      options?: { readonly fallbackError?: string },
    ): Promise<boolean> => {
      if (activeKeyRef.current !== null) {
        return false;
      }
      activeKeyRef.current = key;
      setActiveKey(key);
      try {
        return await executeControlledDownload(requestUrl, options);
      } finally {
        activeKeyRef.current = null;
        if (mountedRef.current) {
          setActiveKey(null);
        }
      }
    },
    [],
  );

  return {
    activeKey,
    pending: activeKey !== null,
    isDownloading: (key: TKey) => activeKey === key,
    download,
  };
}
