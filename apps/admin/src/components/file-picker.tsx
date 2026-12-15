import { FolderOpenIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type QueryKey, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  extractFileExtension,
  FILE_SELECTION_PERMISSIONS,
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
import { type ComponentProps, useId, useState } from "react";
import { useTranslations } from "use-intl";

import { formatApiErrorMessage } from "../lib/api-error";
import { useAttachmentQueryOptions } from "../lib/attachment-query";
import { useAdminDateTime } from "../lib/date";
import { useAdminFormat } from "../lib/format";
import { defineTableSearch, enumFilter, stringFilter } from "../lib/table-search";
import { Can } from "./can";
import { storedPreview, useFilePreview } from "./file-preview";
import { ServerDataTable } from "./server-data-table";

const pickerSearch = defineTableSearch({
  defaultPageSize: 10,
  columnFilters: ["fileType"],
  filters: { keyword: stringFilter, fileType: enumFilter(ALLOWED_UPLOAD_EXTENSIONS) },
});

type Candidate = ApiComponents["schemas"]["FileCandidate"];
type Page = ApiComponents["schemas"]["FileCandidates"];

// The business form supplies the typed endpoint and its target. The picker owns
// the draft and the query, so closing it never writes a business reference.
export type FilePickerQuery<TKey extends QueryKey> = (
  query: ReturnType<typeof pickerSearch.toQuery>,
) => Pick<UseQueryOptions<Page, unknown, Page, TKey>, "queryKey" | "queryFn">;

interface FilePickerProps<TKey extends QueryKey> {
  queryOptions: FilePickerQuery<TKey>;
  extensions: readonly string[];
  sizeLimit: number;
  disabled?: boolean;
  maxFiles: number;
  retainedIds: ReadonlySet<number>;
  remaining: number;
  onSelect: (files: Candidate[]) => void;
}

export function FilePicker<TKey extends QueryKey>(props: FilePickerProps<TKey>) {
  const t = useTranslations("transfer");
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const { formatBytes } = useAdminFormat();
  return (
    <Can permission={FILE_SELECTION_PERMISSIONS}>
      {/* Keep the picker inside the parent dialog but outside its form so Enter cannot submit the record. */}
      <Dialog container={trigger?.form?.parentElement}>
        <DialogTrigger
          ref={setTrigger}
          disabled={props.disabled}
          render={<Button type="button" variant="outline" size="sm" />}
        >
          <HugeiconsIcon icon={FolderOpenIcon} aria-hidden="true" />
          {t("pickFile")}
        </DialogTrigger>
        <DialogContent
          finalFocus={() => trigger}
          className="flex max-h-[90dvh] min-w-0 flex-col gap-4 sm:max-w-3xl"
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{t("pickFile")}</DialogTitle>
            <DialogDescription>
              {t("countLimit", { count: props.maxFiles })} ·{" "}
              {t("attachmentLimits", {
                formats: props.extensions.join(", "),
                size: formatBytes(props.sizeLimit),
              })}
            </DialogDescription>
          </DialogHeader>
          <CandidateTable {...props} />
        </DialogContent>
      </Dialog>
    </Can>
  );
}

type CandidateRow = Candidate & {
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
      </span>
    </label>
  );
}

function CandidateTable<TKey extends QueryKey>({
  queryOptions,
  extensions,
  sizeLimit,
  maxFiles,
  retainedIds,
  remaining,
  onSelect,
}: FilePickerProps<TKey>) {
  const t = useTranslations("transfer");
  const files = useTranslations("files");
  const form = useUiLabels("form", {});
  const formatDateTime = useAdminDateTime();
  const multiple = maxFiles > 1;
  // ServerDataTable clears its bulk actions on filter changes. A picker draft spans filters and pages.
  const [selected, setSelected] = useState<Candidate[]>([]);
  const available = remaining - selected.length;
  const [search, setSearch] = useState(() => pickerSearch.validateSearch({}));
  const { query, tableState } = pickerSearch.createControls(search, setSearch);
  const result = useQuery({ ...queryOptions(query), ...useAttachmentQueryOptions() });
  const loading = result.isPending || result.fetchStatus !== "idle";
  const page = !loading && result.isSuccess ? result.data : undefined;
  const preview = useFilePreview(page?.items.map((file) => storedPreview(file)) ?? []);
  const rows: CandidateRow[] | undefined = page?.items.map((file) => {
    const metadata = validateUploadFileMeta({
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      maxSizeBytes: sizeLimit,
    });
    const retained = retainedIds.has(file.id);
    const checked = selected.some((item) => item.id === file.id);
    return {
      ...file,
      checked: retained || checked,
      disabled:
        !metadata.ok ||
        !extensions.includes(metadata.extension) ||
        retained ||
        (multiple && !checked && available === 0),
      onCheckedChange: multiple
        ? (next) =>
            setSelected((current) =>
              next === true ? [...current, file] : current.filter((item) => item.id !== file.id),
            )
        : undefined,
    };
  });
  const columns: DataTableColumnDefList<CandidateRow> = [
    {
      id: "fileType",
      accessorKey: "originalName",
      header: files("name"),
      enableHiding: false,
      size: 278,
      cell: CandidateName,
    },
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
    createActionsColumn<CandidateRow>({
      size: 72,
      maxInline: 1,
      actions: [
        {
          id: "preview",
          label: t("preview"),
          hidden: ({ original }) => !preview.canPreview(original.id),
          onSelect: ({ original }) => preview.open(original.id),
        },
      ],
    }),
  ];
  const table = (
    <ServerDataTable
      columns={columns}
      data={rows}
      total={page?.total}
      preferenceKey="file-picker"
      loading={loading}
      isError={result.isError}
      errorMessage={formatApiErrorMessage(result.error, files("loadFailed"))}
      onRetry={() => void result.refetch()}
      enableSorting={false}
      tableState={tableState}
      getRowId={(file) => String(file.id)}
      searchPlaceholder={t("searchFiles")}
      filters={
        <DataTableFacetedFilter
          columnId="fileType"
          options={extensions.map((value) => ({
            value,
            label: value.slice(1).toUpperCase(),
          }))}
          selectionMode="single"
          showCounts={false}
          title={files("fileType")}
        />
      }
    />
  );
  return (
    <>
      <ScrollArea className="-mr-3 -ml-1 min-h-0 min-w-0 pr-3 pl-1">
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
          disabled={!page || !selected.length}
          render={<Button type="button" size="sm" />}
          onClick={() => onSelect(selected)}
        >
          {t("confirmSelection")}
        </DialogClose>
      </DialogFooter>
    </>
  );
}
