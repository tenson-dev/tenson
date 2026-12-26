import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents, ApiPaths } from "@tenson/api-client";
import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  IMPORT_JOB_STATUSES,
  type ImportConflictPolicy,
  type ImportJobPhase,
  importJobAcceptedSchema,
  importJobStatusSchema,
  type MessageParams,
  importSuccessSchema,
  importValidationFailureSchema,
  validateXlsxFileMeta,
  type ValidationKey,
} from "@tenson/shared";
import { toast } from "@tenson/ui/components/toast";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import type { AdminMessages } from "../../i18n/messages";
import { formatApiErrorMessage, formatResponseErrorMessage } from "../api/api-error";
import { apiFetchClient } from "../api/client";
import { type AppQueryKey, invalidateQueryScope } from "../api/query-keys";
import { useIsMounted } from "../hooks/use-is-mounted";
import { type ImportRealtimeEvent, subscribeImportRealtimeEvents } from "./import-realtime";

type ImportSuccess = ApiComponents["schemas"]["ImportSuccess"];
type ImportFailure = ApiComponents["schemas"]["ImportValidationFailure"];
type ImportJobStatus = ApiComponents["schemas"]["ImportJobStatus"];

type ImportMessage = ValidationKey | `system.imports.${keyof AdminMessages["system"]["imports"]}`;
type TranslateImport = (key: ImportMessage, params?: MessageParams) => string;

export interface AsyncImportProgress {
  readonly jobId: number;
  readonly module: string;
  readonly fileName: string;
  readonly phase: ImportJobPhase | null;
  readonly processedRows: number;
  readonly totalRows: number | null;
  readonly errorCount: number;
}

export interface ImportState {
  readonly files: readonly File[];
  readonly submitting: boolean;
  readonly asyncJob: AsyncImportProgress | null;
  readonly failure: ImportFailure | null;
  readonly success: ImportSuccess | null;
}

type ImportPath = Extract<keyof ApiPaths, `${string}/import`>;
type WorkbookUpload = {
  [Path in ImportPath]: {
    path: Path;
    file: File;
    conflictPolicy: NonNullable<
      ApiPaths[Path]["post"]["requestBody"]["content"]["multipart/form-data"]["conflictPolicy"]
    >;
    mode?: ApiPaths[Path]["post"]["requestBody"]["content"]["multipart/form-data"]["mode"];
  };
}[ImportPath];

export function uploadWorkbook(
  { path, file, conflictPolicy, mode }: WorkbookUpload,
  api = apiFetchClient,
) {
  return api.POST(path, {
    // The generated binary field is a string. Its multipart serializer writes the File
    // under that name and lets the browser supply the boundary.
    body: { file: file.name, conflictPolicy, ...(mode ? { mode } : {}) },
    bodySerializer(body) {
      const form = new FormData();
      form.set("file", file, body.file);
      if (body.conflictPolicy) form.set("conflictPolicy", body.conflictPolicy);
      if (body.mode) form.set("mode", body.mode);
      return form;
    },
    parseAs: "stream",
  });
}

export interface ImportControllerPorts {
  readonly requestImport: (
    file: File,
    policy: ImportConflictPolicy,
  ) => Promise<{ response: Response; error?: unknown }>;
  readonly requestJobStatus?: (
    jobId: number,
  ) => Promise<{ data?: ImportJobStatus; response?: Response; error?: unknown }>;
  readonly subscribeRealtime?: (listener: (event: ImportRealtimeEvent) => void) => () => void;
  readonly pollIntervalMs?: number;
  readonly notifyError: (message: string) => void;
  readonly notifySuccess: (message: string) => void;
  readonly invalidate: () => Promise<void>;
  readonly onCompleted?: () => void;
  readonly onStateChange?: (state: ImportState) => void;
  readonly isMounted?: () => boolean;
}

export type ImportSubmitOutcome =
  | { readonly kind: "busy" }
  | { readonly kind: "invalid"; readonly reason: string }
  | { readonly kind: "validation_failed"; readonly failure: ImportFailure }
  | { readonly kind: "error"; readonly message: string }
  | ({ readonly kind: "succeeded" } & ImportSuccess);

export function isValidImportFile(file: Pick<File, "name" | "size"> & { readonly type?: string }) {
  return validateXlsxFileMeta({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    maxSizeBytes: DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  });
}

// Large multipart requests bypass the idempotency cache. Lock synchronously before the first await.
export function createImportController(ports: ImportControllerPorts) {
  const isMounted = ports.isMounted ?? (() => true);
  const subscribeRealtime = ports.subscribeRealtime ?? subscribeImportRealtimeEvents;
  const pollIntervalMs = Math.max(250, ports.pollIntervalMs ?? 2_000);

  let state: ImportState = {
    files: [],
    submitting: false,
    asyncJob: null,
    failure: null,
    success: null,
  };
  let submittingLock = false;
  let cancelAsyncMonitor: (() => void) | null = null;

  const setState = (next: ImportState) => {
    state = next;
    if (isMounted()) {
      ports.onStateChange?.(state);
    }
  };

  const stopMonitoring = () => {
    if (cancelAsyncMonitor) {
      const stop = cancelAsyncMonitor;
      cancelAsyncMonitor = null;
      stop();
    }
  };

  return {
    getState(): ImportState {
      return state;
    },

    canClose(): boolean {
      return !submittingLock;
    },

    dispose(): void {
      stopMonitoring();
      submittingLock = false;
    },

    selectFiles(nextFiles: readonly File[]): void {
      if (submittingLock) return;
      setState({
        ...state,
        files: nextFiles.slice(0, 1),
        asyncJob: null,
        failure: null,
        success: null,
      });
    },

    reset(): boolean {
      if (submittingLock) return false;
      stopMonitoring();
      setState({
        files: [],
        submitting: false,
        asyncJob: null,
        failure: null,
        success: null,
      });
      return true;
    },

    async submit(
      translate: TranslateImport,
      policy: ImportConflictPolicy = "error",
    ): Promise<ImportSubmitOutcome> {
      if (submittingLock) {
        return { kind: "busy" };
      }

      const file = state.files[0];
      if (!file) {
        const reason = translate("validation.xlsxSelect");
        ports.notifyError(reason);
        return { kind: "invalid", reason };
      }

      const validation = isValidImportFile(file);
      if (!validation.ok) {
        const reason = translate(validation.messageKey, validation.messageParams);
        ports.notifyError(reason);
        return { kind: "invalid", reason };
      }

      submittingLock = true;
      setState({
        ...state,
        submitting: true,
        asyncJob: null,
        failure: null,
        success: null,
      });

      const finishSuccess = async (data: ImportSuccess): Promise<ImportSubmitOutcome> => {
        try {
          await ports.invalidate();
        } catch {
          // A failed list refresh cannot undo a committed import.
        }
        stopMonitoring();
        submittingLock = false;
        setState({
          files: [],
          submitting: false,
          asyncJob: null,
          failure: null,
          success: data,
        });
        ports.notifySuccess(translate("system.imports.success", data));
        if (isMounted()) ports.onCompleted?.();
        return { kind: "succeeded", ...data };
      };

      const finishValidationFailure = (nextFailure: ImportFailure): ImportSubmitOutcome => {
        stopMonitoring();
        submittingLock = false;
        setState({
          ...state,
          submitting: false,
          asyncJob: null,
          failure: nextFailure,
        });
        ports.notifyError(nextFailure.message);
        return { kind: "validation_failed", failure: nextFailure };
      };

      const finishError = (message: string): ImportSubmitOutcome => {
        stopMonitoring();
        submittingLock = false;
        setState({
          ...state,
          submitting: false,
          asyncJob: null,
        });
        ports.notifyError(message);
        return { kind: "error", message };
      };

      try {
        const { response, error } = await ports.requestImport(file, policy);
        if (response.status === 422) {
          const failure = importValidationFailureSchema.safeParse(error);
          if (!failure.success) {
            return finishError(translate("system.imports.unreadableResult"));
          }
          return finishValidationFailure(failure.data);
        }

        if (response.status === 202) {
          const accepted = importJobAcceptedSchema.safeParse(
            await response.json().catch(() => undefined),
          );
          if (!accepted.success) {
            return finishError(translate("system.imports.unreadableResult"));
          }
          const { jobId, module, fileName } = accepted.data;
          setState({
            ...state,
            submitting: true,
            asyncJob: {
              jobId,
              module,
              fileName,
              phase: null,
              processedRows: 0,
              totalRows: null,
              errorCount: 0,
            },
          });

          return await new Promise<ImportSubmitOutcome>((resolve) => {
            let settled = false;
            let pollTimer: ReturnType<typeof setInterval> | null = null;
            let unsubscribe: (() => void) | null = null;

            const cleanup = () => {
              if (pollTimer) {
                clearInterval(pollTimer);
                pollTimer = null;
              }
              if (unsubscribe) {
                const unsub = unsubscribe;
                unsubscribe = null;
                unsub();
              }
            };
            cancelAsyncMonitor = cleanup;

            const settleOnce = (
              outcomePromise: Promise<ImportSubmitOutcome> | ImportSubmitOutcome,
            ) => {
              if (settled) return;
              settled = true;
              cleanup();
              void Promise.resolve(outcomePromise).then(resolve);
            };

            const applyTerminalStatus = (statusDto: ImportJobStatus) => {
              if (statusDto.status === IMPORT_JOB_STATUSES.COMPLETED) {
                settleOnce(
                  finishSuccess({
                    totalRows: statusDto.totalRows,
                    importedCount: statusDto.importedCount,
                    createdCount: statusDto.createdCount,
                    updatedCount: statusDto.updatedCount,
                    skippedCount: statusDto.skippedCount,
                  }),
                );
                return;
              }
              if (statusDto.status === IMPORT_JOB_STATUSES.VALIDATION_FAILED) {
                settleOnce(
                  finishValidationFailure({
                    code: "IMPORT_VALIDATION_FAILED",
                    message: statusDto.errorMessage ?? translate("system.imports.validationFailed"),
                    totalRows: statusDto.totalRows,
                    failedRowCount: statusDto.failedRowCount,
                    importedCount: 0,
                    errorCount: statusDto.errorCount,
                    errors: statusDto.errors,
                    errorsTruncated: statusDto.errorsTruncated,
                    errorReportFileId: statusDto.errorReportFileId,
                    errorReportFileName: statusDto.errorReportFileName,
                    errorReportUploadFailed: statusDto.errorReportUploadFailed,
                  }),
                );
                return;
              }
              if (statusDto.status === IMPORT_JOB_STATUSES.FAILED) {
                settleOnce(
                  finishError(statusDto.errorMessage ?? translate("system.imports.failed")),
                );
              }
            };

            unsubscribe = subscribeRealtime((event) => {
              if (settled || event.payload.jobId !== jobId || event.payload.module !== module) {
                return;
              }
              if (event.type === "progress") {
                setState({
                  ...state,
                  asyncJob: {
                    jobId,
                    module,
                    fileName,
                    phase: event.payload.phase,
                    processedRows: event.payload.processedRows,
                    totalRows: event.payload.totalRows,
                    errorCount: event.payload.errorCount,
                  },
                });
                return;
              }

              const completed = event.payload;
              if (completed.status === "completed") {
                settleOnce(
                  finishSuccess({
                    totalRows: completed.totalRows,
                    importedCount: completed.importedCount,
                    createdCount: completed.createdCount,
                    updatedCount: completed.updatedCount,
                    skippedCount: completed.skippedCount,
                  }),
                );
                return;
              }

              if (completed.status === "validation_failed") {
                if (ports.requestJobStatus) {
                  void ports
                    .requestJobStatus(jobId)
                    .then(({ data }) => {
                      const parsed = importJobStatusSchema.safeParse(data);
                      if (parsed.success) {
                        applyTerminalStatus(parsed.data);
                        return;
                      }
                      settleOnce(
                        finishValidationFailure({
                          code: "IMPORT_VALIDATION_FAILED",
                          message:
                            completed.message ?? translate("system.imports.validationFailed"),
                          totalRows: completed.totalRows,
                          failedRowCount: completed.failedRowCount,
                          importedCount: 0,
                          errorCount: completed.errorCount,
                          errors: [],
                          errorsTruncated: false,
                          errorReportFileId: completed.errorReportFileId,
                          errorReportFileName: completed.errorReportFileName,
                          errorReportUploadFailed: completed.errorReportUploadFailed,
                        }),
                      );
                    })
                    .catch(() => {
                      settleOnce(
                        finishValidationFailure({
                          code: "IMPORT_VALIDATION_FAILED",
                          message:
                            completed.message ?? translate("system.imports.validationFailed"),
                          totalRows: completed.totalRows,
                          failedRowCount: completed.failedRowCount,
                          importedCount: 0,
                          errorCount: completed.errorCount,
                          errors: [],
                          errorsTruncated: false,
                          errorReportFileId: completed.errorReportFileId,
                          errorReportFileName: completed.errorReportFileName,
                          errorReportUploadFailed: completed.errorReportUploadFailed,
                        }),
                      );
                    });
                } else {
                  settleOnce(
                    finishValidationFailure({
                      code: "IMPORT_VALIDATION_FAILED",
                      message: completed.message ?? translate("system.imports.validationFailed"),
                      totalRows: completed.totalRows,
                      failedRowCount: completed.failedRowCount,
                      importedCount: 0,
                      errorCount: completed.errorCount,
                      errors: [],
                      errorsTruncated: false,
                      errorReportFileId: completed.errorReportFileId,
                      errorReportFileName: completed.errorReportFileName,
                      errorReportUploadFailed: completed.errorReportUploadFailed,
                    }),
                  );
                }
                return;
              }

              settleOnce(finishError(completed.message ?? translate("system.imports.failed")));
            });

            if (ports.requestJobStatus) {
              const fetchStatus = ports.requestJobStatus;
              let polling = false;
              const pollOnce = () => {
                if (settled || polling) return;
                polling = true;
                void fetchStatus(jobId)
                  .then(({ data }) => {
                    if (settled) return;
                    const parsed = importJobStatusSchema.safeParse(data);
                    if (!parsed.success) return;
                    const dto = parsed.data;
                    if (
                      dto.status === IMPORT_JOB_STATUSES.PENDING ||
                      dto.status === IMPORT_JOB_STATUSES.PROCESSING
                    ) {
                      setState({
                        ...state,
                        asyncJob: {
                          jobId,
                          module,
                          fileName,
                          phase: dto.phase,
                          processedRows: dto.processedRows,
                          totalRows: dto.totalRows > 0 ? dto.totalRows : null,
                          errorCount: dto.errorCount,
                        },
                      });
                      return;
                    }
                    applyTerminalStatus(dto);
                  })
                  .catch(() => undefined)
                  .finally(() => {
                    polling = false;
                  });
              };
              pollTimer = setInterval(pollOnce, pollIntervalMs);
            }
          });
        }

        if (!response.ok) {
          const message = formatResponseErrorMessage(
            response.status,
            error,
            translate("system.imports.failed"),
          );
          return finishError(message);
        }

        const result = importSuccessSchema.safeParse(await response.json().catch(() => undefined));
        if (!result.success) {
          try {
            await ports.invalidate();
          } catch {
            // A failed list refresh cannot undo a committed import.
          }
          stopMonitoring();
          submittingLock = false;
          setState({
            files: [],
            submitting: false,
            asyncJob: null,
            failure: null,
            success: null,
          });
          const message = translate("system.imports.unreadableSuccess");
          ports.notifyError(message);
          return { kind: "error", message };
        }
        return await finishSuccess(result.data);
      } catch (error) {
        const message = formatApiErrorMessage(error, translate("system.imports.retryFailed"));
        return finishError(message);
      } finally {
        if (submittingLock) {
          stopMonitoring();
          submittingLock = false;
          setState({
            ...state,
            submitting: false,
            asyncJob: null,
          });
        }
      }
    },
  };
}

export type ImportController = ReturnType<typeof createImportController>;

export function useImportController(options: {
  readonly requestImport: ImportControllerPorts["requestImport"];
  readonly requestJobStatus?: ImportControllerPorts["requestJobStatus"];
  readonly invalidateKeys: readonly AppQueryKey[];
}) {
  const queryClient = useQueryClient();
  const translate = useTranslations();
  const isMounted = useIsMounted();

  const controllerRef = useRef<ImportController | null>(null);

  const [state, setState] = useState<ImportState>({
    files: [],
    submitting: false,
    asyncJob: null,
    failure: null,
    success: null,
  });

  useEffect(() => {
    return () => {
      controllerRef.current?.dispose();
    };
  }, []);

  const getController = useCallback((): ImportController => {
    if (controllerRef.current === null) {
      controllerRef.current = createImportController({
        requestImport: options.requestImport,
        requestJobStatus: options.requestJobStatus,
        notifyError: (message) => toast.error(message),
        notifySuccess: (message) => toast.success(message),
        invalidate: async () => {
          await invalidateQueryScope(queryClient, options.invalidateKeys);
        },
        onStateChange: (next) => setState(next),
        isMounted,
      });
    }
    return controllerRef.current;
  }, [
    isMounted,
    queryClient,
    options.requestImport,
    options.requestJobStatus,
    options.invalidateKeys,
  ]);

  const selectFiles = useCallback(
    (nextFiles: readonly File[]) => {
      getController().selectFiles(nextFiles);
    },
    [getController],
  );

  const reset = useCallback(() => getController().reset(), [getController]);

  const canClose = useCallback(() => getController().canClose(), [getController]);

  const submit = useCallback(
    (policy: ImportConflictPolicy) => getController().submit(translate, policy),
    [getController, translate],
  );

  return {
    files: state.files,
    submitting: state.submitting,
    asyncJob: state.asyncJob,
    failure: state.failure,
    success: state.success,
    selectFiles,
    reset,
    canClose,
    submit,
  };
}
