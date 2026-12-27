import {
  ArrowDown02Icon,
  ArrowUp02Icon,
  CloudUploadIcon,
  InformationCircleIcon,
  Undo02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { QueryKey } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  FILE_SELECTION_PERMISSIONS,
  PERMISSIONS,
  validateUploadFileMeta,
} from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { FileTypeIcon } from "@tenson/ui/blocks/file-type-icon";
import { Button } from "@tenson/ui/components/button";
import {
  FileInput,
  FileInputDropzone,
  FileInputTrigger,
  type FileRejection,
} from "@tenson/ui/components/file-input";
import { Progress, ProgressValue } from "@tenson/ui/components/progress";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { formatApiErrorMessage } from "../../lib/api/api-error";
import {
  progressUploadTransport,
  requestFileDownload,
  uploadQueuedFile,
  useControlledDownload,
  type ControlledDownloadResult,
  type DirectUploadProgress,
  type UploadedFileItem,
} from "../../lib/api/file-transfer";
import { useAdminFormat } from "../../lib/i18n/format";
import { enumFilter } from "../../lib/table/table-search";
import { Can } from "../auth/can";
import { FilePicker, type FilePickerQuery, type FilePickerFilters } from "./file-picker";
import {
  type FileAccess,
  localPreview,
  managedFileAccess,
  PreviewName,
  storedPreview,
  useFilePreview,
} from "./file-preview";

export type AttachmentValue = (number | File)[] | null;

interface AttachmentOptions {
  readonly uploadSource?: "standalone" | "general_attachment";
  readonly onValueChange?: (value: AttachmentValue) => void;
  readonly saved?: FileAccess & {
    readonly files: readonly ApiComponents["schemas"]["AttachmentItem"][];
  };
  readonly maxFiles: number;
  readonly allowedExtensions?: readonly string[];
  readonly maxSizeBytes?: number;
}

type Saved = {
  id: string;
  status: "saved" | "pendingRemoval";
  file: ApiComponents["schemas"]["AttachmentItem"];
  access: FileAccess;
};

type Picked = Omit<Saved, "status"> & { status: "picked" };

type Candidate = { id: string; file: File } & (
  | { status: "queued" }
  | { status: "uploading"; pending: Promise<void>; progress: DirectUploadProgress }
  | { status: "uploaded"; confirmed: UploadedFileItem }
  | { status: "failed"; error: string; confirmationId?: number }
);

type Entry = Saved | Picked | Candidate;

function isSaved(item: Entry): item is Saved {
  return item.status === "saved" || item.status === "pendingRemoval";
}

function isStored(item: Entry): item is Saved | Picked {
  return isSaved(item) || item.status === "picked";
}

// 待上传的文件允许提交并等待确认。失败项必须显式重试或移除，不能静默当成清空字段。
function selection(items: Entry[]): AttachmentValue {
  const value: (number | File)[] = [];
  for (const item of items) {
    if (item.status === "failed") return null;
    if (item.status === "pendingRemoval") continue;
    if (isStored(item)) value.push(item.file.id);
    else if (item.status === "uploaded") value.push(item.confirmed.id);
    else value.push(item.file);
  }
  return value;
}

function initialEntries(saved: AttachmentOptions["saved"]): Entry[] {
  return (
    saved?.files.map((file) => ({
      id: `saved-${file.id}`,
      status: "saved" as const,
      file,
      access: saved,
    })) ?? []
  );
}

export function useAttachmentField(options: AttachmentOptions) {
  return useFileQueue(options);
}

export function useStandaloneUploadQueue(onUploaded: () => void) {
  return useFileQueue({ maxFiles: Infinity }, { onUploaded });
}

function useFileQueue(
  {
    saved: initial,
    uploadSource = FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
    onValueChange,
    maxFiles,
    allowedExtensions,
    maxSizeBytes = DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  }: AttachmentOptions,
  standalone?: { onUploaded: () => void },
) {
  const sizeLimit = Math.min(maxSizeBytes, DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES);
  const extensions: readonly string[] = ALLOWED_UPLOAD_EXTENSIONS.filter(
    (ext) => !allowedExtensions || allowedExtensions.includes(ext),
  );
  const t = useTranslations("transfer");
  const translateValidation = useTranslations();
  // A background refresh must not overwrite the selection in an open edit dialog.
  const [saved] = useState(initial);
  const initialSelection = useMemo(() => selection(initialEntries(saved)), [saved]);
  // 已保存文件和上传队列共享同一个顺序。确认仅更新对应项，不按响应顺序追加。
  const [items, setItems] = useState<Entry[]>(() => initialEntries(saved));
  const [resetCount, setResetCount] = useState(0);
  const retainedIds = new Set(
    items.flatMap((item) =>
      item.status === "saved" || item.status === "picked" ? [item.file.id] : [],
    ),
  );
  const candidates = items.filter((item) => !isStored(item));
  const remaining = maxFiles - retainedIds.size - candidates.length;
  const sortable = items.filter(
    (item) => item.status !== "pendingRemoval" && item.status !== "failed",
  );
  const nextId = useRef(0);
  // Saving can join a transfer started by a previous render. Only the current
  // selection counts, even when the confirmation arrives after a removal.
  const live = useRef(items);
  const mounted = useRef(true);
  const onValueChangeRef = useRef(onValueChange);
  const listeners = useRef(new Set<(value: AttachmentValue) => void>());
  useEffect(() => {
    onValueChangeRef.current = onValueChange;
  }, [onValueChange]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const notify = useCallback((nextValue: AttachmentValue) => {
    onValueChangeRef.current?.(nextValue);
    for (const listener of listeners.current) {
      listener(nextValue);
    }
  }, []);

  const subscribe = useCallback((listener: (value: AttachmentValue) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  function update(next: Entry[]) {
    live.current = next;
    setItems(next);
    notify(selection(next));
  }

  const reset = useCallback(
    (options?: { silent?: boolean }) => {
      const next = initialEntries(saved);
      live.current = next;
      setItems(next);
      setResetCount((count) => count + 1);
      if (!options?.silent) {
        notify(selection(next));
      }
    },
    [notify, saved],
  );

  const clear = useCallback(
    (options?: { silent?: boolean }) => {
      live.current = [];
      setItems([]);
      setResetCount((count) => count + 1);
      if (!options?.silent) {
        notify([]);
      }
    },
    [notify],
  );

  function select(files: File[]) {
    // FileInput 只发布校验通过的选择。单文件替换时保留原件，直到保存或撤销。
    const next: Entry[] = live.current
      .filter((item) =>
        isStored(item) ? item.status !== "picked" || maxFiles !== 1 : files.includes(item.file),
      )
      .map((item) =>
        maxFiles === 1 && files.length && isSaved(item)
          ? { ...item, status: "pendingRemoval" }
          : item,
      );
    for (const file of files) {
      if (!next.some((item) => item.file === file)) {
        next.push({ id: `upload-${nextId.current++}`, file, status: "queued" });
      }
    }
    update(next);
  }

  function pick(files: ApiComponents["schemas"]["AttachmentItem"][]) {
    const next: Entry[] =
      maxFiles === 1
        ? live.current.filter(isSaved).map((item) => ({ ...item, status: "pendingRemoval" }))
        : live.current.slice();
    for (const file of files) {
      // 重新选回待移除的原件时沿用记录下载权限，并恢复到它在草稿中的位置。
      const original = next.findIndex((item) => isStored(item) && item.file.id === file.id);
      if (original !== -1) {
        const item = next[original]!;
        if (item.status === "pendingRemoval") next[original] = { ...item, status: "saved" };
      } else {
        next.push({
          id: `picked-${file.id}`,
          status: "picked",
          file,
          access: managedFileAccess,
        });
      }
    }
    update(next);
  }

  function toggleRemoval(entry: Entry) {
    if (!isSaved(entry)) {
      update(live.current.filter((item) => item.id !== entry.id));
      return;
    }
    update(
      live.current.map((item) =>
        item.id === entry.id
          ? { ...entry, status: entry.status === "saved" ? "pendingRemoval" : "saved" }
          : item,
      ),
    );
  }

  function move(entry: Entry, target: Entry | undefined) {
    const from = live.current.findIndex((item) => item.id === entry.id);
    const to = live.current.findIndex((item) => item.id === target?.id);
    if (from === -1 || to === -1 || from === to) return;
    // 上传进度可能已更新，交换队列里的最新条目，不能写回渲染时的快照。
    const next = live.current.slice();
    const moved = next.splice(from, 1, ...next.slice(to, to + 1));
    next.splice(to, 1, ...moved);
    update(next);
  }

  function finish(next: Candidate) {
    const index = live.current.findIndex((item) => item.id === next.id);
    if (mounted.current && index !== -1) update(live.current.with(index, next));
  }

  function upload(candidate: Candidate): Candidate {
    const { file, id } = candidate;
    const confirmationId = candidate.status === "failed" ? candidate.confirmationId : undefined;
    function onProgress(progress: DirectUploadProgress) {
      const item = live.current.find((entry) => entry.id === id);
      if (item?.status === "uploading" && item.progress !== progress) finish({ ...item, progress });
    }
    const pending = uploadQueuedFile({
      file,
      confirmationId,
      bizType: standalone ? FILE_BIZ_TYPES.STANDALONE : uploadSource,
      transport: standalone && progressUploadTransport(onProgress),
      onScanning: () => onProgress("scanning"),
      translateValidation,
      maxSizeBytes: sizeLimit,
    }).then((result) => {
      if (result.ok) {
        finish({ file, id, status: "uploaded", confirmed: result.confirmed });
        if (mounted.current) standalone?.onUploaded();
      } else {
        finish({
          file,
          id,
          status: "failed",
          confirmationId: result.confirmationId,
          error: formatApiErrorMessage(
            result.error,
            t("uploadFailedWithName", { fileName: file.name }),
          ),
        });
      }
    });
    return {
      file,
      id,
      status: "uploading",
      pending,
      progress: confirmationId === undefined ? 0 : "accepted",
    };
  }

  function start() {
    if (live.current.some((item) => item.status === "queued")) {
      update(live.current.map((item) => (item.status === "queued" ? upload(item) : item)));
    }
  }

  function retry(id: string) {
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
    const value = selection(live.current);
    return value?.every((entry) => typeof entry === "number") ? value : null;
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
    standalone: !!standalone,
    queued: items.filter((item) => item.status === "queued").length,
    // 失败项不计入保存数量，但仍为重试保留位置，避免撤销后超限。
    count: sortable.length,
    atCapacity: remaining === 0,
    retainedIds,
    remaining,
    changed: items.some(
      (entry, index) => entry.status !== "saved" || entry.file.id !== saved?.files[index]?.id,
    ),
    candidateLimit: standalone ? undefined : maxFiles === 1 ? 1 : maxFiles - retainedIds.size,
    candidates,
    sortable,
    move,
    toggleRemoval,
    items,
    maxFiles,
    extensions,
    sizeLimit,
    value: selection(items),
    initialValue: initialSelection,
    resetCount,
    subscribe,
    reset,
    clear,
    validate,
    select,
    pick,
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
  saved: "secondary",
  picked: "info",
  pendingRemoval: "warning",
  queued: "secondary",
  uploading: "info",
  uploaded: "success",
  failed: "destructive",
} as const;

// The business endpoint accepts standalone file formats only. Chat-only formats and source
// filters belong to the conversation endpoint, even though both use the same picker.
const standaloneType = enumFilter(ALLOWED_UPLOAD_EXTENSIONS);
function standaloneFilters({ page, pageSize, keyword, fileType }: FilePickerFilters) {
  return { page, pageSize, keyword, fileType: standaloneType.parse(fileType) };
}

export function AttachmentField<TKey extends QueryKey>({
  field,
  disabled,
  queryCandidates,
  id,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: {
  field: ReturnType<typeof useAttachmentField>;
  disabled?: boolean;
  queryCandidates?: FilePickerQuery<TKey, ReturnType<typeof standaloneFilters>>;
  id?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const t = useTranslations("transfer");
  const { formatBytes } = useAdminFormat();
  const [rejectionState, setRejectionState] = useState<{
    resetCount: number;
    items: FileRejection[];
  }>({ resetCount: field.resetCount, items: [] });
  const rejected = rejectionState.resetCount === field.resetCount ? rejectionState.items : [];
  const setRejected = (items: FileRejection[]) =>
    setRejectionState({ resetCount: field.resetCount, items });
  const triggerTextId = useId();
  const size = formatBytes(field.sizeLimit);
  const formats = field.extensions.join(", ");
  function rejectionMessage(reason: string) {
    if (reason === "file-too-large") return t("sizeLimit", { size });
    if (reason === "file-type") return t("unsupportedFormat");
    if (reason === "too-many-files") return t("countLimit", { count: field.maxFiles });
    return reason;
  }
  const { queued, standalone } = field;
  const preview = useFilePreview(
    standalone
      ? []
      : field.sortable.map((item) =>
          isStored(item)
            ? storedPreview(item.file, item.access)
            : localPreview(
                item.id,
                item.file,
                item.status === "uploaded" ? item.confirmed.id : undefined,
              ),
        ),
  );
  return (
    <div className="min-w-0 space-y-2">
      <Can permission={PERMISSIONS.SYSTEM_FILE_UPLOAD}>
        <FileInput
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          aria-label={ariaLabelledBy ? undefined : t("chooseFiles")}
          aria-labelledby={ariaLabelledBy}
          announcement={() => null}
          disabled={disabled}
          accept={field.extensions.join(",")}
          maxSize={field.sizeLimit}
          onReject={setRejected}
          validate={field.validate}
          value={field.candidates.map((item) => item.file)}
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
              <FileInputTrigger
                aria-describedby={ariaDescribedBy}
                aria-invalid={ariaInvalid}
                aria-labelledby={ariaLabelledBy ? `${ariaLabelledBy} ${triggerTextId}` : undefined}
                className="h-auto border-0 bg-transparent p-0 font-medium underline underline-offset-4 shadow-none"
                id={id}
              >
                <span id={triggerTextId}>{t("chooseFiles")}</span>
              </FileInputTrigger>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("attachmentLimits", { formats, size })}
            </p>
          </FileInputDropzone>
        </FileInput>
      </Can>
      {queryCandidates && (
        <FilePicker
          permission={FILE_SELECTION_PERMISSIONS}
          queryOptions={(filters) => queryCandidates(standaloneFilters(filters))}
          disabled={disabled}
          sizeLimit={field.sizeLimit}
          extensions={field.extensions}
          maxFiles={field.maxFiles}
          retainedIds={field.retainedIds}
          remaining={field.remaining}
          onSelect={(files) => {
            setRejected([]);
            field.pick(files);
          }}
        />
      )}
      {rejected.length > 0 && (
        <p className="text-xs wrap-anywhere whitespace-pre-line text-destructive" role="alert">
          {rejected
            .map(({ file, reasons }) =>
              t("rejection", { fileName: file.name, reason: rejectionMessage(reasons[0]!) }),
            )
            .join("\n")}
        </p>
      )}
      <ul
        aria-live="polite"
        aria-label={t(standalone ? "queuedFiles" : "attachmentFiles")}
        className="divide-y"
      >
        {field.items.map((item) => {
          const { id, status } = item;
          const removing = status === "pendingRemoval";
          const confirmationFailed = item.status === "failed" && item.confirmationId !== undefined;
          const progress = item.status === "uploading" ? item.progress : undefined;
          const label =
            progress === "accepted"
              ? "confirming"
              : progress === "scanning"
                ? "scanning"
                : confirmationFailed
                  ? "confirmationFailed"
                  : status;
          const previewId = isStored(item) ? item.file.id : id;
          const fileName = isStored(item) ? item.file.originalName : item.file.name;
          const bytes = isStored(item) ? item.file.sizeBytes : item.file.size;
          const atLimit = removing && field.atCapacity;
          const index = field.sortable.indexOf(item);
          return (
            <li key={id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <FileTypeIcon fileName={fileName} size={32} />
              <div className="min-w-0 flex-1 basis-32">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {!removing && preview.canPreview(previewId) ? (
                    <PreviewName name={fileName} onClick={() => preview.open(previewId)} />
                  ) : (
                    <span className="truncate font-medium" title={fileName}>
                      {removing ? <s className="text-muted-foreground">{fileName}</s> : fileName}
                    </span>
                  )}
                  <DictBadge variant={statusVariants[status]}>{t(label)}</DictBadge>
                </div>
                <p className="text-xs text-muted-foreground">{formatBytes(bytes)}</p>
                {standalone && item.status === "uploading" && (
                  <Progress
                    value={typeof item.progress === "number" ? item.progress : 100}
                    aria-label={t("uploadProgress", { fileName })}
                    className="mt-1 gap-1"
                  >
                    <ProgressValue className="text-xs" />
                  </Progress>
                )}
                {item.status === "failed" && (
                  <p role="alert" className="text-xs wrap-anywhere text-destructive">
                    {item.error}
                  </p>
                )}
              </div>
              <div className="ms-auto flex items-center gap-1">
                {!standalone && index !== -1 && field.sortable.length > 1 && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("moveUp", { fileName })}
                      disabled={disabled || index === 0}
                      onClick={() => field.move(item, field.sortable[index - 1])}
                    >
                      <HugeiconsIcon icon={ArrowUp02Icon} aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("moveDown", { fileName })}
                      disabled={disabled || index === field.sortable.length - 1}
                      onClick={() => field.move(item, field.sortable[index + 1])}
                    >
                      <HugeiconsIcon icon={ArrowDown02Icon} aria-hidden="true" />
                    </Button>
                  </>
                )}
                {isStored(item) && (
                  <AttachmentDownload
                    file={item.file}
                    requestDownload={item.access.requestDownload}
                  />
                )}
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
                      aria-label={t(confirmationFailed ? "retryConfirmation" : "retryFile", {
                        fileName,
                      })}
                      onClick={() => field.retry(id)}
                    >
                      {t("retry")}
                    </Button>
                  </Can>
                )}
                {(!standalone || status === "queued" || status === "failed") && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={disabled || atLimit}
                    title={atLimit ? t("countLimit", { count: field.maxFiles }) : undefined}
                    aria-label={t(removing ? "undoRemoval" : "removeFile", { fileName })}
                    onClick={() => {
                      setRejected([]);
                      field.toggleRemoval(item);
                    }}
                  >
                    {removing && <HugeiconsIcon icon={Undo02Icon} size={14} aria-hidden="true" />}
                    {t(removing ? "undo" : "remove")}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {preview.dialog}
      {field.items.some((item) => item.status === "pendingRemoval") && (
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
      {!standalone && queued > 0 && (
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
