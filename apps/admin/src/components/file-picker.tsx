import { FolderOpenIcon, ViewIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { LiteDebouncer } from "@tanstack/pacer-lite";
import { type QueryKey, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import {
  AGENT_CANDIDATE_EXTENSIONS,
  AGENT_CANDIDATE_SOURCES,
  type PermissionCode,
  validateUploadFileMeta,
} from "@workspace/shared";
import {
  DataTableEmpty,
  DataTableSearch,
  DataTablePagination,
  DataTableFacetedFilter,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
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
import { cn } from "@workspace/ui/lib/utils";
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
import { useAdminFormat } from "../lib/format";
import { defineTableSearch, enumFilter, stringFilter } from "../lib/table-search";
import { usePageBounds } from "../lib/use-page-bounds";
import { AdminDataTable } from "./admin-data-table";
import { PdfReadability } from "./agent/pdf-readability";
import { Can } from "./can";
import { type FileAccess, PreviewImage, storedPreview, useFilePreview } from "./file-preview";
import { QueryErrorAlert } from "./query-error-alert";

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
          className="flex max-h-[80dvh] min-w-0 flex-col gap-4 p-4 sm:max-w-4xl sm:p-6"
        >
          <DialogHeader className="shrink-0 gap-1 pr-8">
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription className="text-xs text-balance">
              {t("countLimit", { count: props.maxFiles })} ·{" "}
              {t("sizeLimit", { size: formatBytes(props.sizeLimit) })}
            </DialogDescription>
          </DialogHeader>
          <CandidateGallery key={draftId} {...props} />
        </DialogContent>
      </Dialog>
    </Can>
  );
}

type Preview = NonNullable<ReturnType<typeof storedPreview>>;

function CandidateImage({ source }: { source: Preview }) {
  const instance = useId();
  const [visible, setVisible] = useState(false);
  const [broken, setBroken] = useState(false);
  // Candidate previews are private. Request only visible images and scope bytes to this picker.
  const observe = useCallback((element: HTMLSpanElement | null) => {
    if (!element) return;
    const observer = new IntersectionObserver(([entry], current) => {
      if (!entry?.isIntersecting) return;
      setVisible(true);
      current.disconnect();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const image = useQuery({
    ...useAttachmentQueryOptions(),
    queryKey: ["picker-image", instance, source.id],
    queryFn: ({ signal }) => source.load(signal),
    staleTime: Infinity,
    enabled: visible,
  });
  return (
    <span
      ref={observe}
      className="flex size-full min-w-0 items-center justify-center overflow-hidden"
    >
      {image.data && !broken ? (
        <PreviewImage
          content={image.data}
          name=""
          className="size-full min-h-0 object-contain"
          onError={() => setBroken(true)}
        />
      ) : image.isError || broken ? (
        <FileTypeIcon fileName={source.name} size={48} />
      ) : (
        <span className="size-full animate-pulse bg-muted motion-reduce:animate-none" />
      )}
    </span>
  );
}

type Choice = Candidate & {
  preview?: Preview;
  checked: boolean;
  disabled: boolean;
  onCheckedChange?: ComponentProps<typeof Checkbox>["onCheckedChange"];
};

function FileTile({ file, open }: { file: Choice; open: () => void }) {
  const id = useId();
  const t = useTranslations("transfer");
  const { formatBytes } = useAdminFormat();
  const control = "absolute top-2 left-2 z-10 border-foreground/25 bg-background shadow-sm";
  return (
    <li
      className={cn(
        "group relative min-w-0 rounded-lg border transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
        file.checked
          ? "border-primary bg-primary/5 ring-1 ring-primary"
          : !file.disabled && "hover:border-primary/50 hover:bg-accent/50",
      )}
    >
      <label
        htmlFor={id}
        className={cn("block h-full", file.disabled ? "cursor-not-allowed" : "cursor-pointer")}
      >
        {file.onCheckedChange ? (
          <Checkbox
            id={id}
            className={control}
            checked={file.checked}
            disabled={file.disabled}
            onCheckedChange={file.onCheckedChange}
          />
        ) : (
          <RadioGroupItem
            id={id}
            value={String(file.id)}
            className={control}
            disabled={file.disabled}
          />
        )}
        <span className="flex aspect-[3/2] w-full items-center justify-center overflow-hidden rounded-t-lg bg-muted/55">
          {file.preview?.kind === "image" ? (
            <CandidateImage source={file.preview} />
          ) : (
            <FileTypeIcon fileName={file.originalName} size={48} />
          )}
        </span>
        <span className="block space-y-0.5 px-2.5 py-2">
          <span
            className="line-clamp-2 text-sm leading-snug font-medium wrap-anywhere"
            title={file.originalName}
          >
            {file.originalName}
          </span>
          <span className="block text-xs text-muted-foreground">{formatBytes(file.sizeBytes)}</span>
          {file.facts?.kind === "pdf" && (
            <PdfReadability facts={file.facts} mode={file.processingMode} />
          )}
          {file.restriction && (
            <output
              className={cn(
                "block text-xs wrap-anywhere",
                file.disabled || file.reasonCode !== "PROBE_PENDING"
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
              aria-live="polite"
            >
              {file.restriction}
            </output>
          )}
        </span>
      </label>
      {file.preview && (
        <Button
          type="button"
          size="icon-sm"
          variant="secondary"
          aria-label={t("previewFile", { fileName: file.originalName })}
          title={t("preview")}
          onClick={open}
          className="absolute top-1 right-1 bg-background/95 shadow-sm hover:bg-background pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100"
        >
          <HugeiconsIcon icon={ViewIcon} aria-hidden />
        </Button>
      )}
    </li>
  );
}

// Only the filter controls need column accessors. Files are rendered as selectable tiles.
const filters: DataTableColumnDefList<Candidate> = [
  { id: "fileType", accessorKey: "originalName" },
  { id: "source", accessorKey: "source" },
];

function CandidateGallery<TKey extends QueryKey>({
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
  const multiple = maxFiles > 1;
  // A picker draft spans filters and pages.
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
  const {
    query,
    tableState: { filterKey, onPageOverflow, ...tableState },
  } = pickerSearch.createControls(search, setSearch);
  const result = useQuery({ ...queryOptions(query), ...useAttachmentQueryOptions() });
  const loading = result.isPending || result.fetchStatus !== "idle";
  const page = !loading && result.isSuccess ? result.data : undefined;
  const { correcting, totalPages } = usePageBounds(
    query.page,
    query.pageSize,
    page?.total,
    onPageOverflow,
  );
  const previews = page?.items.map((file) => storedPreview(file, access)) ?? [];
  const preview = useFilePreview(previews);
  const choices: Choice[] | undefined = page?.items.map((file, index) => {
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
      preview: preview.canPreview(file.id) ? previews[index] : undefined,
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
  const grid = (
    <ul className="grid min-w-0 grid-cols-2 gap-3 p-1 sm:grid-cols-4 md:grid-cols-5">
      {choices?.map((file) => (
        <FileTile key={file.id} file={file} open={() => preview.open(file.id)} />
      ))}
    </ul>
  );
  return (
    <>
      <AdminDataTable<Candidate>
        {...tableState}
        className="min-h-0"
        persistPreferences={false}
        data={page?.items ?? []}
        columns={filters}
        manualFiltering
        manualPagination
        enablePagination
        enableSorting={false}
        rowCount={page?.total ?? 0}
        getRowId={(file) => String(file.id)}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <DataTableSearch
            className="max-w-none sm:min-w-40 sm:flex-1"
            aria-label={t("searchFiles")}
            placeholder={t("searchFiles")}
          />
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
        </div>
        <ScrollArea key={filterKey + ":" + query.page} className="-mx-1 min-h-0 min-w-0 pr-1">
          {result.isError ? (
            <QueryErrorAlert
              message={formatApiErrorMessage(result.error, files("loadFailed"))}
              onRetry={() => void result.refetch()}
            />
          ) : loading || correcting ? (
            <output className="grid min-h-36 place-items-center text-muted-foreground">
              {t("loadingFiles")}
            </output>
          ) : !choices?.length ? (
            <DataTableEmpty />
          ) : multiple ? (
            grid
          ) : (
            <RadioGroup
              aria-label={t("pickFile")}
              className="min-w-0 grid-cols-1"
              value={selected[0] ? String(selected[0].id) : null}
              onValueChange={(value) =>
                setSelected(page?.items.filter((file) => String(file.id) === value) ?? [])
              }
            >
              {grid}
            </RadioGroup>
          )}
        </ScrollArea>
        {totalPages > 1 && (
          <DataTablePagination
            className="shrink-0 justify-center"
            showPageSizeSelector={false}
            showSummary={false}
          />
        )}
      </AdminDataTable>
      {preview.dialog}
      <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end border-t pt-3">
        <output
          className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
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
