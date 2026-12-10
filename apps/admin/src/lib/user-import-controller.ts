import { useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  type MessageParams,
  type UserImportRowError,
  type UserImportSuccessResponse,
  type UserImportValidationFailureResponse,
  validateXlsxFileMeta,
  type ValidationKey,
} from "@workspace/shared";
import { toast } from "@workspace/ui/components/toast";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import type { AdminMessages } from "../i18n/messages";
import { getBrowserApiHeaders } from "../i18n/preferences";
import { normalizeTransferErrorMessage, readResponseErrorMessage } from "./file-transfer";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "./query-keys";

export type UserImportErrorItem = UserImportRowError;

type UserImportMessage =
  | ValidationKey
  | "shell.networkError"
  | `system.imports.${keyof AdminMessages["system"]["imports"]}`;
type TranslateUserImport = (key: UserImportMessage, params?: MessageParams) => string;

export type UserImportFailureState = Omit<
  UserImportValidationFailureResponse,
  "code" | "importedCount"
>;

export interface UserImportState {
  readonly files: readonly File[];
  readonly submitting: boolean;
  readonly failure: UserImportFailureState | null;
}

export interface UserImportControllerPorts {
  readonly fetch?: typeof fetch;
  readonly notifyError: (message: string) => void;
  readonly notifySuccess: (message: string) => void;
  readonly invalidateUsers: () => Promise<void>;
  readonly onCompleted?: () => void;
  readonly onStateChange?: (state: UserImportState) => void;
  readonly isMounted?: () => boolean;
}

export type UserImportSubmitOutcome =
  | { readonly kind: "busy" }
  | { readonly kind: "invalid"; readonly reason: string }
  | { readonly kind: "validation_failed"; readonly failure: UserImportFailureState }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "succeeded"; readonly importedCount: number; readonly totalRows: number };

export function isValidUserImportFile(
  file: Pick<File, "name" | "size"> & { readonly type?: string },
) {
  return validateXlsxFileMeta({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    maxSizeBytes: DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  });
}

/**
 * Pure, Node-testable stateful controller for the atomic `.xlsx` User import workflow.
 * Enforces synchronous re-entrancy locking (essential because 10 MiB multipart uploads bypass
 * the 256 KiB server Idempotency-Key cache), defensive JSON decoding on 200/422 responses,
 * mounted-state guarding, and close locking while a request is in flight.
 */
export function createUserImportController(ports: UserImportControllerPorts) {
  const fetchFn = ports.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const isMounted = ports.isMounted ?? (() => true);

  let state: UserImportState = {
    files: [],
    submitting: false,
    failure: null,
  };
  let submittingLock = false;

  const setState = (next: UserImportState) => {
    state = next;
    if (isMounted()) {
      ports.onStateChange?.(state);
    }
  };

  return {
    getState(): UserImportState {
      return state;
    },

    canClose(): boolean {
      return !submittingLock;
    },

    selectFiles(nextFiles: readonly File[]): void {
      if (submittingLock) return;
      setState({
        ...state,
        files: nextFiles.slice(0, 1),
        failure: null,
      });
    },

    reset(): boolean {
      if (submittingLock) return false;
      setState({
        files: [],
        submitting: false,
        failure: null,
      });
      return true;
    },

    async submit(translate: TranslateUserImport): Promise<UserImportSubmitOutcome> {
      if (submittingLock) {
        return { kind: "busy" };
      }

      const file = state.files[0];
      if (!file) {
        const reason = translate("validation.xlsxSelect");
        ports.notifyError(reason);
        return { kind: "invalid", reason };
      }

      const validation = isValidUserImportFile(file);
      if (!validation.ok) {
        const reason = translate(validation.messageKey, validation.messageParams);
        ports.notifyError(reason);
        return { kind: "invalid", reason };
      }

      submittingLock = true;
      setState({
        ...state,
        submitting: true,
        failure: null,
      });

      try {
        const formData = new FormData();
        formData.append("file", file);

        const response = await fetchFn("/api/users/import", {
          method: "POST",
          credentials: "include",
          headers: getBrowserApiHeaders(),
          body: formData,
        });

        if (response.status === 422) {
          let payload: Partial<UserImportValidationFailureResponse> = {};
          try {
            payload = (await response.json()) as Partial<UserImportValidationFailureResponse>;
          } catch {
            const message = translate("system.imports.unreadableResult");
            ports.notifyError(message);
            return { kind: "error", message };
          }
          const nextFailure: UserImportFailureState = {
            message: payload.message ?? translate("system.imports.validationFailure"),
            totalRows: payload.totalRows ?? 0,
            failedRowCount: payload.failedRowCount ?? 0,
            errorCount: payload.errorCount ?? payload.errors?.length ?? 0,
            errors: payload.errors ?? [],
            errorsTruncated: Boolean(payload.errorsTruncated),
            errorReportFileId: payload.errorReportFileId ?? null,
            errorReportFileName: payload.errorReportFileName ?? null,
          };
          setState({
            ...state,
            failure: nextFailure,
          });
          ports.notifyError(nextFailure.message);
          return { kind: "validation_failed", failure: nextFailure };
        }

        if (!response.ok) {
          const message = await readResponseErrorMessage(
            response,
            translate("system.imports.failed"),
          );
          ports.notifyError(message);
          return { kind: "error", message };
        }

        let successPayload: Partial<UserImportSuccessResponse> = {};
        try {
          successPayload = (await response.json()) as Partial<UserImportSuccessResponse>;
        } catch {
          // Even if body parsing fails after a committed 200, invalidate cache and report success safely.
        }
        const importedCount =
          typeof successPayload.importedCount === "number" ? successPayload.importedCount : 0;
        const totalRows =
          typeof successPayload.totalRows === "number" ? successPayload.totalRows : importedCount;

        try {
          await ports.invalidateUsers();
        } catch {
          // Import already committed (HTTP 200); do not misreport success as failure or invite duplicate retries.
        }
        ports.notifySuccess(translate("system.imports.success", { count: importedCount }));
        submittingLock = false;
        setState({
          files: [],
          submitting: false,
          failure: null,
        });
        if (isMounted()) {
          ports.onCompleted?.();
        }
        return { kind: "succeeded", importedCount, totalRows };
      } catch (error) {
        const message = normalizeTransferErrorMessage(
          error,
          translate("system.imports.retryFailed"),
          translate("shell.networkError"),
        );
        ports.notifyError(message);
        return { kind: "error", message };
      } finally {
        if (submittingLock) {
          submittingLock = false;
          setState({
            ...state,
            submitting: false,
          });
        }
      }
    },
  };
}

export type UserImportController = ReturnType<typeof createUserImportController>;

export function useUserImportController(options: { readonly onCompleted?: () => void } = {}) {
  const queryClient = useQueryClient();
  const translate = useTranslations();
  const mountedRef = useRef(true);
  const onCompletedRef = useRef(options.onCompleted);
  const controllerRef = useRef<UserImportController | null>(null);

  const [state, setState] = useState<UserImportState>({
    files: [],
    submitting: false,
    failure: null,
  });

  useEffect(() => {
    onCompletedRef.current = options.onCompleted;
  }, [options.onCompleted]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const getController = useCallback((): UserImportController => {
    if (controllerRef.current === null) {
      controllerRef.current = createUserImportController({
        notifyError: (message) => toast.error(message),
        notifySuccess: (message) => toast.success(message),
        invalidateUsers: async () => {
          await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.users);
        },
        onCompleted: () => onCompletedRef.current?.(),
        onStateChange: (next) => setState(next),
        isMounted: () => mountedRef.current,
      });
    }
    return controllerRef.current;
  }, [queryClient]);

  const selectFiles = useCallback(
    (nextFiles: readonly File[]) => {
      getController().selectFiles(nextFiles);
    },
    [getController],
  );

  const reset = useCallback(() => getController().reset(), [getController]);

  const canClose = useCallback(() => getController().canClose(), [getController]);

  const submit = useCallback(() => getController().submit(translate), [getController, translate]);

  return {
    files: state.files,
    submitting: state.submitting,
    failure: state.failure,
    selectFiles,
    reset,
    canClose,
    submit,
  };
}
