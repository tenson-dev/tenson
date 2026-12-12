import { FolderOpenIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type QueryKey, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  extractFileExtension,
  FILE_SELECTION_PERMISSIONS,
} from "@workspace/shared";
import {
  DataTableFacetedFilter,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { Button } from "@workspace/ui/components/button";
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
import { useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { formatApiErrorMessage } from "../lib/api-error";
import { useAttachmentQueryOptions } from "../lib/attachment-query";
import { useAdminDateTime } from "../lib/date";
import { useAdminFormat } from "../lib/format";
import { defineTableSearch, enumFilter, stringFilter } from "../lib/table-search";
import { Can } from "./can";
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
  onSelect: (file: Candidate) => void;
}

export function FilePicker<TKey extends QueryKey>(props: FilePickerProps<TKey>) {
  const t = useTranslations("transfer");
  const trigger = useRef<HTMLButtonElement>(null);
  const { formatBytes } = useAdminFormat();
  return (
    <Can permission={FILE_SELECTION_PERMISSIONS}>
      <Dialog>
        <DialogTrigger
          ref={trigger}
          disabled={props.disabled}
          render={<Button type="button" variant="outline" size="sm" />}
        >
          <HugeiconsIcon icon={FolderOpenIcon} aria-hidden="true" />
          {t("pickFile")}
        </DialogTrigger>
        <DialogContent
          finalFocus={() => trigger.current}
          className="flex max-h-[90dvh] min-w-0 flex-col gap-4 sm:max-w-3xl"
          onKeyDown={(event) => {
            // The picker lives inside the record form. Enter in search must not save it.
            if (event.key === "Enter" && event.target instanceof HTMLInputElement)
              event.preventDefault();
          }}
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{t("pickFile")}</DialogTitle>
            <DialogDescription>
              {t("countLimit", { count: 1 })} ·{" "}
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

function CandidateTable<TKey extends QueryKey>({
  queryOptions,
  extensions,
  onSelect,
}: FilePickerProps<TKey>) {
  const t = useTranslations("transfer");
  const files = useTranslations("files");
  const form = useUiLabels("form", {});
  const { formatBytes } = useAdminFormat();
  const formatDateTime = useAdminDateTime();
  const id = useId();
  const [selected, setSelected] = useState<Candidate>();
  const [search, setSearch] = useState(() => pickerSearch.validateSearch({}));
  const { query, tableState } = pickerSearch.createControls(search, setSearch);
  const result = useQuery({ ...queryOptions(query), ...useAttachmentQueryOptions() });
  const loading = result.isPending || result.fetchStatus !== "idle";
  const page = !loading && result.isSuccess ? result.data : undefined;
  const columns: DataTableColumnDefList<Candidate> = [
    {
      id: "fileType",
      accessorKey: "originalName",
      header: files("name"),
      enableHiding: false,
      size: 278,
      cell: ({ row: { original: file } }) => (
        <label
          htmlFor={`${id}-${file.id}`}
          className="flex min-w-0 cursor-pointer items-center gap-3"
        >
          <RadioGroupItem id={`${id}-${file.id}`} value={String(file.id)} className="shrink-0" />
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
      ),
    },
    { accessorKey: "uploaderName", header: files("uploader"), size: 126 },
    {
      accessorKey: "createdAt",
      header: files("uploadedAt"),
      size: 178,
      cell: ({ row }) => formatDateTime(row.original.createdAt, files("detailsDatePattern")),
    },
  ];
  return (
    <>
      <ScrollArea className="-mx-1 min-h-0 min-w-0 px-1">
        <RadioGroup
          aria-label={t("pickFile")}
          className="min-w-0 grid-cols-1"
          value={selected ? String(selected.id) : null}
          onValueChange={(value) =>
            setSelected(page?.items.find((file) => String(file.id) === value))
          }
        >
          <ServerDataTable
            columns={columns}
            data={page?.items}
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
        </RadioGroup>
      </ScrollArea>
      <DialogFooter className="shrink-0 sm:items-center">
        <output
          className="min-w-0 flex-1 truncate text-muted-foreground"
          title={selected?.originalName}
        >
          {page && selected?.originalName}
        </output>
        <DialogClose render={<Button type="button" size="sm" variant="outline" />}>
          {form.cancel}
        </DialogClose>
        <DialogClose
          disabled={!page || !selected}
          render={<Button type="button" size="sm" />}
          onClick={() => selected && onSelect(selected)}
        >
          {t("confirmSelection")}
        </DialogClose>
      </DialogFooter>
    </>
  );
}
