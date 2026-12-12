import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents, ApiPaths } from "@workspace/api-client";
import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  type ImportConflictPolicy,
  type MessageParams,
  importSuccessSchema,
  importValidationFailureSchema,
  validateXlsxFileMeta,
  type ValidationKey,
} from "@workspace/shared";
import { toast } from "@workspace/ui/components/toast";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import type { AdminMessages } from "../i18n/messages";
import { apiFetchClient } from "./api";
import { formatApiErrorMessage, formatResponseErrorMessage } from "./api-error";
import { type AppQueryKey, invalidateQueryScope } from "./query-keys";

type ImportSuccess = ApiComponents["schemas"]["ImportSuccess"];
type ImportFailure = ApiComponents["schemas"]["ImportValidationFailure"];

type ImportMessage = ValidationKey | `system.imports.${keyof AdminMessages["system"]["imports"]}`;
type TranslateImport = (key: ImportMessage, params?: MessageParams) => string;

export interface ImportState {
  readonly files: readonly File[];
  readonly submitting: boolean;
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
  };
}[ImportPath];

export function uploadWorkbook(
  { path, file, conflictPolicy }: WorkbookUpload,
  api = apiFetchClient,
) {
  return api.POST(path, {
    // The generated binary field is a string. Its multipart serializer writes the File
    // under that name and lets the browser supply the boundary.
    body: { file: file.name, conflictPolicy },
    bodySerializer(body) {
      const form = new FormData();
      form.set("file", file, body.file);
      if (body.conflictPolicy) form.set("conflictPolicy", body.conflictPolicy);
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

  let state: ImportState = {
    files: [],
    submitting: false,
    failure: null,
    success: null,
  };
  let submittingLock = false;

  const setState = (next: ImportState) => {
    state = next;
    if (isMounted()) {
      ports.onStateChange?.(state);
    }
  };

  return {
    getState(): ImportState {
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
        success: null,
      });
    },

    reset(): boolean {
      if (submittingLock) return false;
      setState({
        files: [],
        submitting: false,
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
        failure: null,
        success: null,
      });

      try {
        const { response, error } = await ports.requestImport(file, policy);
        if (response.status === 422) {
          const failure = importValidationFailureSchema.safeParse(error);
          if (!failure.success) {
            const message = translate("system.imports.unreadableResult");
            ports.notifyError(message);
            return { kind: "error", message };
          }
          const nextFailure: ImportFailure = failure.data;
          setState({
            ...state,
            failure: nextFailure,
          });
          ports.notifyError(nextFailure.message);
          return { kind: "validation_failed", failure: nextFailure };
        }

        if (!response.ok) {
          const message = formatResponseErrorMessage(
            response.status,
            error,
            translate("system.imports.failed"),
          );
          ports.notifyError(message);
          return { kind: "error", message };
        }

        const result = importSuccessSchema.safeParse(await response.json().catch(() => undefined));
        try {
          await ports.invalidate();
        } catch {
          // A failed list refresh cannot undo a committed import.
        }
        submittingLock = false;
        setState({
          files: [],
          submitting: false,
          failure: null,
          success: result.success ? result.data : null,
        });
        if (!result.success) {
          const message = translate("system.imports.unreadableSuccess");
          ports.notifyError(message);
          return { kind: "error", message };
        }
        ports.notifySuccess(translate("system.imports.success", result.data));
        if (isMounted()) ports.onCompleted?.();
        return { kind: "succeeded", ...result.data };
      } catch (error) {
        const message = formatApiErrorMessage(error, translate("system.imports.retryFailed"));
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

export type ImportController = ReturnType<typeof createImportController>;

export function useImportController(options: {
  readonly requestImport: ImportControllerPorts["requestImport"];
  readonly invalidateKeys: readonly AppQueryKey[];
}) {
  const queryClient = useQueryClient();
  const translate = useTranslations();
  const mountedRef = useRef(true);

  const controllerRef = useRef<ImportController | null>(null);

  const [state, setState] = useState<ImportState>({
    files: [],
    submitting: false,
    failure: null,
    success: null,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const getController = useCallback((): ImportController => {
    if (controllerRef.current === null) {
      controllerRef.current = createImportController({
        requestImport: options.requestImport,
        notifyError: (message) => toast.error(message),
        notifySuccess: (message) => toast.success(message),
        invalidate: async () => {
          await invalidateQueryScope(queryClient, options.invalidateKeys);
        },
        onStateChange: (next) => setState(next),
        isMounted: () => mountedRef.current,
      });
    }
    return controllerRef.current;
  }, [queryClient, options.requestImport, options.invalidateKeys]);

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
    failure: state.failure,
    success: state.success,
    selectFiles,
    reset,
    canClose,
    submit,
  };
}
