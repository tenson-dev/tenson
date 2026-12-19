import { FolderOpenIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { LiteDebouncer } from "@tanstack/pacer-lite";
import { type QueryKey, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import {
  AGENT_CANDIDATE_EXTENSIONS,
  AGENT_CANDIDATE_SOURCES,
  extractFileExtension,
  type PermissionCode,
  validateUploadFileMeta,
} from "@workspace/shared";
import {
  createActionsColumn,
  DataTableFacetedFilter,
  type DataTableColumnDefList,
  type DataTableRow,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@workspace/ui/components/dialog";
import { RadioGroup, RadioGroupItem } from "@workspace/ui/components/radio-group";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { useUiLabels } from "@workspace/ui/lib/labels";
import {
  type ComponentProps,
  type RefObject,
  useId,
  useState,
  useCallback,
  useMemo,
  useEffect,
  useEffectEvent,
} from "react";
import { useTranslations } from "use-intl";

import { formatApiErrorMessage } from "../lib/api-error";
import { useAttachmentQueryOptions } from "../lib/attachment-query";
import { useAdminDateTime } from "../lib/date";
import { useAdminFormat } from "../lib/format";
import { defineTableSearch, enumFilter, stringFilter } from "../lib/table-search";
import { PdfReadability } from "./agent/pdf-readability";
import { Can } from "./can";
import { type FileAccess, storedPreview, useFilePreview } from "./file-preview";
import { ServerDataTable } from "./server-data-table";

const pickerSearch = defineTableSearch({
  defaultPageSize: 10,
  columnFilters: ["fileType", "source"],
  filters: {
    keyword: stringFilter,
    fileType: enumFilter(AGENT_CANDIDATE_EXTENSIONS),
    source: enumFilter(AGENT_CANDIDATE_SOURCES),
  },
});

type Candidate = ApiComponents["schemas"]["FileCandidate"] &
  Partial<
    Pick<
      ApiComponents["schemas"]["AgentAttachmentCandidate"],
      "source" | "canSend" | "restriction" | "reasonCode" | "facts" | "processingMode"
    >
  >;
type Page = Omit<ApiComponents["schemas"]["FileCandidates"], "items"> & { items: Candidate[] };

// Each caller supplies the source endpoint and target. The picker owns the unconfirmed selection.
export type FilePickerFilters = ReturnType<typeof pickerSearch.toQuery>;
export type FilePickerQuery<TKey extends QueryKey, TFilters = FilePickerFilters> = (
  query: TFilters,
) => Pick<UseQueryOptions<Page, unknown, Page, TKey>, "queryKey" | "queryFn">;

interface FilePickerProps<TKey extends QueryKey> {
  queryOptions: FilePickerQuery<TKey>;
  permission: readonly PermissionCode[];
  label?: string;
  hint?: string;
  compact?: boolean;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  sources?: { value: NonNullable<Candidate["source"]>; label: string }[];
  access?: Pick<FileAccess, "requestPreview">;
  extensions: readonly string[];
  sizeLimit: number;
  disabled?: boolean;
  maxFiles: number;
  retainedIds: ReadonlySet<number>;
  remaining: number;
  onSelect: (files: Candidate[]) => void;
  checkSelection?: (
    ids: number[],
    signal: AbortSignal,
  ) => Promise<
    ({ fileId: number; canSend: boolean; restriction: string | null } & Pick<
      Candidate,
      "facts" | "processingMode"
    >)[]
  >;
}

export function FilePicker<TKey extends QueryKey>(props: FilePickerProps<TKey>) {
  const t = useTranslations("transfer");
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const { formatBytes } = useAdminFormat();
  const { triggerRef, compact } = props;
  // 关闭动画结束前就可能重新打开，每次打开都必须使用独立的选择和筛选状态。
  const [draftId, setDraftId] = useState(0);
  const label = props.label ?? t("pickFile");
  const assignTrigger = useCallback(
    (element: HTMLButtonElement | null) => {
      setTrigger(element);
      if (triggerRef) triggerRef.current = element;
    },
    [triggerRef],
  );
  return (
    <Can permission={props.permission}>
      {/* Keep the picker inside the parent dialog but outside its form so Enter cannot submit the record. */}
      <Dialog
        container={trigger?.form?.parentElement}
        onOpenChange={(open) => {
          if (open) setDraftId((id) => id + 1);
        }}
      >
        <DialogTrigger
          ref={assignTrigger}
          disabled={props.disabled}
          aria-label={label}
          title={label}
          render={
            <Button
              type="button"
              variant={compact ? "ghost" : "outline"}
              size={compact ? "icon-sm" : "sm"}
            />
          }
        >
          <HugeiconsIcon icon={FolderOpenIcon} aria-hidden="true" />
          {!compact && label}
        </DialogTrigger>
        <DialogContent
          finalFocus={() => trigger}
          className={
            props.sources
              ? "flex max-h-dvh min-w-0 flex-col gap-4 sm:max-w-4xl"
              : "flex max-h-dvh min-w-0 flex-col gap-4 sm:max-w-3xl"
          }
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>
              {t("countLimit", { count: props.maxFiles })} ·{" "}
              {props.sources
                ? t("sizeLimit", { size: formatBytes(props.sizeLimit) })
                : t("attachmentLimits", {
                    formats: props.extensions.join(", "),
                    size: formatBytes(props.sizeLimit),
                  })}
              {props.hint && <span className="block">{props.hint}</span>}
            </DialogDescription>
          </DialogHeader>
          <CandidateTable key={draftId} {...props} />
        </DialogContent>
      </Dialog>
    </Can>
  );
}

type CandidateRow = Candidate & {
  canPreview: boolean;
  checked: boolean;
  disabled: boolean;
  onCheckedChange?: ComponentProps<typeof Checkbox>["onCheckedChange"];
};

// TanStack renders the cell as a React component. Its identity must survive each toggle to retain focus.
function CandidateName({ row: { original: file } }: { row: DataTableRow<CandidateRow> }) {
  const id = useId();
  const { formatBytes } = useAdminFormat();
  return (
    <label
      htmlFor={id}
      className="flex min-w-0 cursor-pointer items-center gap-3 has-disabled:cursor-not-allowed"
    >
      {file.onCheckedChange ? (
        <Checkbox
          id={id}
          checked={file.checked}
          disabled={file.disabled}
          onCheckedChange={file.onCheckedChange}
        />
      ) : (
        <RadioGroupItem
          id={id}
          value={String(file.id)}
          className="shrink-0"
          disabled={file.disabled}
        />
      )}
      <FileTypeIcon fileName={file.originalName} size={32} />
      <span className="min-w-0">
        <span className="block truncate font-medium" title={file.originalName}>
          {file.originalName}
        </span>
        <span className="block text-xs text-muted-foreground">
          {extractFileExtension(file.originalName)?.slice(1).toUpperCase()} ·{" "}
          {formatBytes(file.sizeBytes)}
        </span>
        {file.facts?.kind === "pdf" && (
          <PdfReadability facts={file.facts} mode={file.processingMode} />
        )}
        {file.restriction && (
          <output
            className={
              file.disabled || file.reasonCode !== "PROBE_PENDING"
                ? "block text-xs text-destructive"
                : "block text-xs text-muted-foreground"
            }
            aria-live="polite"
          >
            {file.restriction}
          </output>
        )}
      </span>
    </label>
  );
}

function CandidateTable<TKey extends QueryKey>({
  queryOptions,
  sources,
  access,
  extensions,
  sizeLimit,
  maxFiles,
  retainedIds,
  remaining,
  onSelect,
  checkSelection,
}: FilePickerProps<TKey>) {
  const t = useTranslations("transfer");
  const files = useTranslations("files");
  const form = useUiLabels("form", {});
  const chat = useTranslations("shell.copilot");
  const formatDateTime = useAdminDateTime();
  const multiple = maxFiles > 1;
  // ServerDataTable clears its bulk actions on filter changes. A picker draft spans filters and pages.
  const [selected, setSelected] = useState<Candidate[]>([]);
  const selectionDelay = useMemo(
    () => new LiteDebouncer((check: () => void) => check(), { wait: 100 }),
    [],
  );
  const inspect = useEffectEvent(async (ids: number[], signal: AbortSignal) => {
    if (!checkSelection) return;
    try {
      const results = await checkSelection(ids, signal);
      if (signal.aborted) return;
      setSelected((current) =>
        current.map((item) => {
          const result = results.find((row) => row.fileId === item.id);
          return result
            ? {
                ...item,
                canSend: result.canSend,
                facts: result.facts,
                processingMode: result.processingMode,
                restriction: result.restriction,
                reasonCode: null,
              }
            : item;
        }),
      );
    } catch (error) {
      if (signal.aborted) return;
      const restriction = formatApiErrorMessage(error, chat("checkFailed"));
      setSelected((current) =>
        current.map((item) =>
          ids.includes(item.id) ? { ...item, restriction, reasonCode: null } : item,
        ),
      );
    }
  });
  useEffect(() => {
    // A page change keeps the selection. Deselecting or closing the picker
    // cancels polling so a late result cannot reselect an earlier choice.
    const ids = selected
      .filter((item) => item.reasonCode === "PROBE_PENDING")
      .map((item) => item.id);
    if (!ids.length) return;
    const controller = new AbortController();
    // Coalesce quick keyboard selections into one check for the current set.
    selectionDelay.maybeExecute(() => void inspect(ids, controller.signal));
    return () => {
      selectionDelay.cancel();
      controller.abort();
    };
  }, [selectionDelay, selected]);
  // A single-file field replaces the current file. Only multiple selection consumes extra slots.
  const available = (multiple ? remaining : maxFiles) - selected.length;
  const [search, setSearch] = useState(() => pickerSearch.validateSearch({}));
  const { query, tableState } = pickerSearch.createControls(search, setSearch);
  const result = useQuery({ ...queryOptions(query), ...useAttachmentQueryOptions() });
  const loading = result.isPending || result.fetchStatus !== "idle";
  const page = !loading && result.isSuccess ? result.data : undefined;
  const preview = useFilePreview(page?.items.map((file) => storedPreview(file, access)) ?? []);
  const rows: CandidateRow[] | undefined = page?.items.map((file) => {
    const metadata =
      file.canSend === undefined &&
      validateUploadFileMeta({
        fileName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        maxSizeBytes: sizeLimit,
      });
    const retained = retainedIds.has(file.id);
    const choice = selected.find((item) => item.id === file.id);
    const checked = Boolean(choice);
    const needsCheck = Boolean(
      checkSelection && (file.reasonCode === "PROBE_PENDING" || file.reasonCode === "PROBE_FAILED"),
    );
    return {
      ...(choice ?? file),
      canPreview: preview.canPreview(file.id),
      checked: retained || checked,
      disabled:
        (file.canSend === false && !needsCheck && !checked) ||
        (metadata && (!metadata.ok || !extensions.includes(metadata.extension))) ||
        retained ||
        (multiple && !checked && available <= 0),
      onCheckedChange: multiple
        ? (next) =>
            setSelected((current) =>
              next === true
                ? [
                    ...current,
                    needsCheck
                      ? { ...file, restriction: chat("checking"), reasonCode: "PROBE_PENDING" }
                      : file,
                  ]
                : current.filter((item) => item.id !== file.id),
            )
        : undefined,
    };
  });
  // The viewer restores focus to the inline action. Keep its cell mounted while the viewer is open.
  const openPreview = preview.open;
  const previewColumn = useMemo(
    () =>
      createActionsColumn<CandidateRow>({
        size: 72,
        maxInline: 1,
        actions: [
          {
            id: "preview",
            label: t("preview"),
            hidden: ({ original }) => !original.canPreview,
            onSelect: ({ original }) => openPreview(original.id),
          },
        ],
      }),
    [openPreview, t],
  );
  const columns: DataTableColumnDefList<CandidateRow> = [
    {
      id: "fileType",
      accessorKey: "originalName",
      header: files("name"),
      enableHiding: false,
      size: 278,
      cell: CandidateName,
    },
    ...(sources
      ? [
          {
            accessorKey: "source",
            header: files("source"),
            size: 116,
            cell: ({ row }) => sources.find(({ value }) => value === row.original.source)?.label,
          } satisfies DataTableColumnDefList<CandidateRow>[number],
        ]
      : []),
    {
      accessorKey: "uploaderName",
      header: files("uploader"),
      size: 160,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{row.original.uploaderName}</span>
          {row.original.uploaderArchived ? (
            <DictBadge variant="secondary">{files("archivedUploader")}</DictBadge>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "createdAt",
      header: files("uploadedAt"),
      size: 178,
      cell: ({ row }) => formatDateTime(row.original.createdAt, files("detailsDatePattern")),
    },
    previewColumn,
  ];
  const table = (
    <ServerDataTable
      columns={columns}
      data={rows}
      total={page?.total}
      preferenceKey={sources ? "available-files" : "file-picker"}
      loading={loading}
      isError={result.isError}
      errorMessage={formatApiErrorMessage(result.error, files("loadFailed"))}
      onRetry={() => void result.refetch()}
      enableSorting={false}
      tableState={tableState}
      getRowId={(file) => String(file.id)}
      searchPlaceholder={t("searchFiles")}
      filters={
        <>
          {sources && (
            <DataTableFacetedFilter
              columnId="source"
              options={sources}
              selectionMode="single"
              showCounts={false}
              title={files("source")}
            />
          )}
          <DataTableFacetedFilter
            columnId="fileType"
            options={(sources ? AGENT_CANDIDATE_EXTENSIONS : extensions).map((value) => ({
              value,
              label: value.slice(1).toUpperCase(),
            }))}
            selectionMode="single"
            showCounts={false}
            title={files("fileType")}
          />
        </>
      }
    />
  );
  return (
    <>
      <ScrollArea className="-mr-3 -ml-1 min-h-0 min-w-0 pr-3 pl-1">
        {sources && (
          <details className="mb-3 text-sm text-muted-foreground">
            <summary className="w-fit cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring">
              {chat("supportedFormats")}
            </summary>
            <p className="mt-1 wrap-anywhere">{extensions.join(", ")}</p>
          </details>
        )}
        {multiple ? (
          table
        ) : (
          <RadioGroup
            aria-label={t("pickFile")}
            className="min-w-0 grid-cols-1"
            value={selected[0] ? String(selected[0].id) : null}
            onValueChange={(value) =>
              setSelected(page?.items.filter((file) => String(file.id) === value) ?? [])
            }
          >
            {table}
          </RadioGroup>
        )}
      </ScrollArea>
      {preview.dialog}
      <DialogFooter className="shrink-0 sm:items-center">
        <output
          className="min-w-0 flex-1 truncate text-muted-foreground"
          title={page && selected.map((file) => file.originalName).join(", ")}
        >
          {multiple ? t("remainingFiles", { count: available }) : page && selected[0]?.originalName}
        </output>
        <DialogClose render={<Button type="button" size="sm" variant="outline" />}>
          {form.cancel}
        </DialogClose>
        <DialogClose
          disabled={
            !page ||
            !selected.length ||
            available < 0 ||
            selected.some((item) => item.canSend === false)
          }
          render={<Button type="button" size="sm" />}
          onClick={() => onSelect(selected)}
        >
          {t("confirmSelection")}
        </DialogClose>
      </DialogFooter>
    </>
  );
}
