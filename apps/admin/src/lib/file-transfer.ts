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

import { getBrowserApiHeaders } from "../i18n/preferences";
import { apiFetchClient } from "./api";
import {
  type ApiFetchClient,
  createIdempotencyKeyTracker,
  createIdempotentApiClient,
} from "./api-action";
import { type AppQueryKey, INVALIDATE_SCOPES, invalidateQueryScope } from "./query-keys";

export const DEFAULT_TRANSFER_NETWORK_ERROR = "无法连接服务端，请检查网络后重试";
export const POPUP_BLOCKED_DOWNLOAD_MESSAGE = "浏览器拦截了下载窗口，请允许弹窗后重试";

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

/**
 * Triggers a browser file download for an in-memory Blob and releases its object URL cleanly.
 */
export function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

/**
 * Normalizes transport/API errors into localized Chinese messages, preventing raw browser
 * `TypeError("Failed to fetch")` strings from leaking into user-facing toasts.
 */
export function normalizeTransferErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof TypeError) {
    return DEFAULT_TRANSFER_NETWORK_ERROR;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
  ) {
    return error.message;
  }
  return fallback;
}

export async function readResponseErrorMessage(
  response: Pick<Response, "status" | "json">,
  fallbackPrefix: string,
): Promise<string> {
  const fallback = `${fallbackPrefix}（HTTP ${response.status}）`;
  try {
    const payload = (await response.json()) as { message?: unknown };
    if (typeof payload?.message === "string" && payload.message.trim().length > 0) {
      return payload.message;
    }
  } catch {
    // Ignore non-JSON or truncated error response bodies.
  }
  return fallback;
}

export interface FileTransferPorts {
  readonly fetch?: typeof fetch;
  readonly triggerBlobDownload?: (blob: Blob, fileName: string) => void;
  readonly openWindow?: (
    url: string,
    target: string,
    features: string,
  ) => Window | null | undefined;
  readonly notifySuccess?: (message: string) => void;
  readonly notifyInfo?: (message: string) => void;
  readonly notifyError?: (message: string) => void;
  readonly invalidateQueryKeys?: (keys: readonly AppQueryKey[]) => Promise<void>;
}

const defaultOpenWindow = (url: string, target: string, features: string) =>
  window.open(url, target, features);

/**
 * Opens a short-lived controlled download URL in a new tab and surfaces a clear localized
 * error toast when the browser popup blocker rejects `window.open(...)` (`null` return).
 */
export function openControlledDownloadUrl(
  url: string,
  ports?: Pick<FileTransferPorts, "openWindow" | "notifyError">,
): boolean {
  const opener = ports?.openWindow ?? defaultOpenWindow;
  const notifyError = ports?.notifyError ?? ((msg: string) => toast.error(msg));
  const popup = opener(url, "_blank", "noopener,noreferrer");
  if (popup === null) {
    notifyError(POPUP_BLOCKED_DOWNLOAD_MESSAGE);
    return false;
  }
  return true;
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
      const totalRowsText =
        totalRows !== undefined ? `（约 ${totalRows.toLocaleString()} 条）` : "";
      notifyInfo(
        `数据量较大${totalRowsText}，已转入后台异步导出。完成后将通过消息提醒，也可在右上角「我的导出记录」查看与下载`,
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
      options.successMessage ? options.successMessage(fileName) : `已开始下载「${fileName}」`,
    );
    return { kind: "downloaded", fileName };
  } catch (error) {
    const message = normalizeTransferErrorMessage(error, `${options.errorPrefix}，请稍后重试`);
    notifyError(message);
    return { kind: "failed", message };
  }
}

export interface ControlledDownloadResult {
  readonly data?: ControlledDownloadUrlPayload;
  readonly error?: unknown;
}

/**
 * Requests a short-lived controlled presigned GET URL and opens it with popup-blocker detection.
 */
export async function executeControlledDownload(
  requestUrl: () => Promise<ControlledDownloadResult>,
  options: { readonly fallbackError?: string } = {},
  ports?: Pick<FileTransferPorts, "openWindow" | "notifyError">,
): Promise<boolean> {
  const fallbackError = options.fallbackError ?? "获取受控下载链接失败";
  const notifyError = ports?.notifyError ?? ((msg: string) => toast.error(msg));

  try {
    const { data, error } = await requestUrl();
    if (error || !data?.downloadUrl) {
      notifyError(normalizeTransferErrorMessage(error, fallbackError));
      return false;
    }
    return openControlledDownloadUrl(data.downloadUrl, ports);
  } catch (error) {
    notifyError(normalizeTransferErrorMessage(error, fallbackError));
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

const defaultDirectUploadTransport: DirectUploadTransport = {
  async putObject({ url, headers, file }) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "PUT",
        headers,
        body: file,
      });
    } catch (error) {
      throw new Error(normalizeTransferErrorMessage(error, "对象存储直传失败"));
    }
    if (!response.ok) {
      throw new Error(`对象存储直传失败（HTTP ${response.status}）`);
    }
  },
};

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
    transport = defaultDirectUploadTransport,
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
    throw new Error(normalizeTransferErrorMessage(error, "申请上传预签名链接失败"));
  }
  if (presignResult.error || !presignResult.data) {
    throw new Error(normalizeTransferErrorMessage(presignResult.error, "申请上传预签名链接失败"));
  }

  await transport.putObject({
    url: presignResult.data.uploadUrl,
    headers: presignResult.data.headers,
    file,
  });

  let confirmResult: Awaited<ReturnType<ApiFetchClient["POST"]>>;
  try {
    confirmResult = await api.POST("/api/files/{id}/confirm", {
      params: { path: { id: presignResult.data.fileId } },
    });
  } catch (error) {
    throw new Error(normalizeTransferErrorMessage(error, "文件落盘确认失败"));
  }
  if (confirmResult.error || !confirmResult.data) {
    throw new Error(normalizeTransferErrorMessage(confirmResult.error, "文件落盘确认失败"));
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
    throw new Error(normalizeTransferErrorMessage(result.error, "获取受控下载链接失败"));
  }
  return result.data;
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
      notifySuccess(`文件「${confirmed.originalName}」已上传并确认落盘`);
    } catch (error) {
      remaining.push(file);
      const msg = normalizeTransferErrorMessage(error, `上传「${file.name}」失败`);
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
