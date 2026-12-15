import {
  Add01Icon,
  BookBookmark01Icon,
  Copy01Icon,
  Delete02Icon,
  InformationCircleIcon,
  PencilEdit02Icon,
  RefreshIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { DICT_CODES, getBuiltinDictValues, PERMISSIONS } from "@workspace/shared";
import { DataTableRowActions, DataTableSearchInput } from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@workspace/ui/components/empty";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { Skeleton } from "@workspace/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { toast } from "@workspace/ui/components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/tooltip";
import { cn } from "@workspace/ui/lib/utils";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { DictTag } from "../../../components/dict-tag";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { rowActionIcons } from "../../../components/row-action-icons";
import { AdminPage } from "../../../components/server-data-table";
import {
  type DictDataItem,
  DictItemFormDialog,
  DictTypeFormDialog,
  type DictTypeItem,
} from "../../../components/system/dictionary-modals";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api, apiFetchClient } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { ApiHttpError } from "../../../lib/api-error";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { getDictionaryText } from "../../../lib/dict";
import { type ApiQueryKey, INVALIDATE_SCOPES } from "../../../lib/query-keys";

const EMPTY_TYPES: DictTypeItem[] = [];
const EMPTY_ITEMS: DictDataItem[] = [];
const DIRECTORY_SKELETON_KEYS = ["a", "b", "c", "d", "e"] as const;
const ITEM_SKELETON_KEYS = ["a", "b", "c"] as const;

type DictDeleteTarget =
  | { kind: "type"; target: DictTypeItem }
  | { kind: "item"; dictTypeId: number; target: DictDataItem };

export const Route = createFileRoute("/_dashboard/system/dictionaries")({
  validateSearch: (search: Record<string, unknown>): { keyword?: string; typeId?: number } => {
    const rawKeyword = typeof search.keyword === "string" ? search.keyword.trim() : "";
    const rawTypeId = Number(search.typeId);
    return {
      ...(rawKeyword.length > 0 ? { keyword: rawKeyword } : {}),
      ...(Number.isInteger(rawTypeId) && rawTypeId > 0 ? { typeId: rawTypeId } : {}),
    };
  },
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_DICT_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.dictionaries.title") }],
  }),
  component: DictionariesPage,
});

function DictionariesPage() {
  const tSystem = useTranslations("system");
  const locale = useLocale();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const keyword = search.keyword ?? "";
  const canUpdateDict = useHasPermission(PERMISSIONS.SYSTEM_DICT_UPDATE);
  const canDeleteDict = useHasPermission(PERMISSIONS.SYSTEM_DICT_DELETE);

  const typesQuery = useQuery({
    queryKey: ["get", "/api/dictionaries", "directory", keyword] satisfies ApiQueryKey,
    queryFn: async ({ signal }) => {
      const types: DictTypeItem[] = [];
      for (let page = 1; ; page++) {
        const { data, error, response } = await apiFetchClient.GET("/api/dictionaries", {
          params: { query: { page, pageSize: 100, keyword: keyword || undefined } },
          signal,
        });
        if (!data) throw ApiHttpError.fromPayload(response, error);
        types.push(...data.items);
        if (page * data.pageSize >= data.total) return types;
      }
    },
  });

  const dictTypes = typesQuery.data ?? EMPTY_TYPES;
  // An explicit deep link must never open another Dictionary for editing.
  const selectedType =
    search.typeId === undefined
      ? dictTypes[0]
      : dictTypes.find((item) => item.id === search.typeId);

  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (search.typeId === selectedType?.id && search.typeId !== undefined) {
      selectedButton.current?.scrollIntoView({ block: "nearest" });
    }
  }, [search.typeId, selectedType?.id]);

  const itemsQuery = $api.useQuery(
    "get",
    "/api/dictionaries/{typeId}/items",
    {
      params: { path: { typeId: selectedType?.id ?? 0 } },
    },
    {
      enabled: Boolean(selectedType),
    },
  );

  const dictItems = selectedType ? (itemsQuery.data?.items ?? EMPTY_ITEMS) : EMPTY_ITEMS;

  const builtinValues = selectedType && getBuiltinDictValues(selectedType.code);
  const isBuiltinSelected = builtinValues !== undefined;
  const missingValues = builtinValues?.filter(
    (value) => !dictItems.some((item) => item.value === value),
  );
  const isBuiltinComplete = isBuiltinSelected && missingValues?.length === 0;
  const createItemDisabled = itemsQuery.isPending || itemsQuery.isError || isBuiltinComplete;

  const [typeDialogOpen, setTypeDialogOpen] = useState(false);
  const [editingType, setEditingType] = useState<DictTypeItem | null>(null);
  const [itemDialogOpen, setItemDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<DictDataItem | null>(null);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const deleteConfirm = useConfirmAction<DictDeleteTarget>();
  const refreshAction = useApiAction();

  const handleCopy = async (token: string, text: string, successMessage: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedToken(token);
      toast.success(successMessage);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedToken((current) => (current === token ? null : current));
      }, 1800);
    } catch {
      toast.error(tSystem("dictionaries.copyFailed"));
    }
  };

  const updateKeyword = (nextValue: string) => {
    const nextKeyword = nextValue.trim();
    void navigate({
      search: nextKeyword ? { keyword: nextKeyword } : {},
      replace: true,
    });
  };

  const handleRefreshCache = async () => {
    await refreshAction.run((api) => api.POST("/api/dictionaries/refresh-cache"), {
      fallbackError: tSystem("dictionaries.refreshFailed"),
      successMessage: (data) =>
        tSystem("dictionaries.refreshed", { count: data?.clearedKeys ?? 0 }),
      invalidateKeys: INVALIDATE_SCOPES.dictionaryLookup,
    });
  };

  const openCreateItemDialog = () => {
    setEditingItem(null);
    setItemDialogOpen(true);
  };

  const createItemButton = (
    <Button
      disabled={createItemDisabled}
      onClick={openCreateItemDialog}
      size="sm"
      type="button"
      variant={isBuiltinComplete ? "outline" : "default"}
    >
      <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Add01Icon} strokeWidth={2} />
      {tSystem("dictionaries.createItem")}
    </Button>
  );

  return (
    <AdminPage
      actions={
        <>
          <Can permission={PERMISSIONS.SYSTEM_DICT_REFRESH}>
            <Button
              disabled={refreshAction.pending}
              onClick={() => {
                void handleRefreshCache();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <HugeiconsIcon
                aria-hidden="true"
                className={cn("size-3.5", refreshAction.pending && "animate-spin")}
                icon={RefreshIcon}
                strokeWidth={1.8}
              />
              {refreshAction.pending
                ? tSystem("common.refreshing")
                : tSystem("common.refreshCache")}
            </Button>
          </Can>
          <Can permission={PERMISSIONS.SYSTEM_DICT_CREATE}>
            <Button
              onClick={() => {
                setEditingType(null);
                setTypeDialogOpen(true);
              }}
              size="sm"
              type="button"
            >
              <HugeiconsIcon
                aria-hidden="true"
                className="size-3.5"
                icon={Add01Icon}
                strokeWidth={2}
              />
              {tSystem("dictionaries.create")}
            </Button>
          </Can>
        </>
      }
      description={tSystem("dictionaries.description")}
      title={tSystem("dictionaries.title")}
    >
      <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start">
        <aside className="flex flex-col overflow-hidden rounded-xl border bg-card">
          <div className="space-y-2.5 border-b p-3">
            <DataTableSearchInput
              aria-label={tSystem("dictionaries.search")}
              className="w-full max-w-none"
              onValueChange={updateKeyword}
              placeholder={tSystem("dictionaries.searchPlaceholder")}
              value={keyword}
            />
            <div className="flex items-center justify-between px-0.5 text-[11px] text-muted-foreground">
              <span>
                {typesQuery.isPending
                  ? tSystem("dictionaries.loading")
                  : tSystem("dictionaries.totalCount", { count: dictTypes.length })}
              </span>
              {keyword ? (
                <button
                  className="font-medium text-primary transition-colors hover:underline"
                  onClick={() => updateKeyword("")}
                  type="button"
                >
                  {tSystem("dictionaries.clearSearch")}
                </button>
              ) : null}
            </div>
          </div>

          <ScrollArea className="max-h-[calc(100vh-17rem)] min-h-[240px]">
            <div className="space-y-1 p-2">
              {typesQuery.isPending ? (
                DIRECTORY_SKELETON_KEYS.map((skeletonKey) => (
                  <div className="space-y-2 rounded-lg p-2.5" key={skeletonKey}>
                    <div className="flex items-center justify-between gap-2">
                      <Skeleton className="h-4 w-28" />
                      <Skeleton className="h-4 w-9 rounded-md" />
                    </div>
                    <Skeleton className="h-3 w-36" />
                  </div>
                ))
              ) : typesQuery.isError ? (
                <div className="p-1">
                  <QueryErrorAlert
                    message={tSystem("dictionaries.loadFailed")}
                    onRetry={() => void typesQuery.refetch()}
                  />
                </div>
              ) : dictTypes.length === 0 ? (
                <Empty className="gap-2.5 px-4 py-10">
                  <EmptyHeader className="gap-1.5">
                    <EmptyMedia variant="icon">
                      <HugeiconsIcon
                        aria-hidden="true"
                        icon={BookBookmark01Icon}
                        strokeWidth={1.8}
                      />
                    </EmptyMedia>
                    <EmptyDescription className="text-xs">
                      {tSystem("dictionaries.noMatches")}
                    </EmptyDescription>
                  </EmptyHeader>
                  {keyword ? (
                    <EmptyContent>
                      <Button
                        onClick={() => updateKeyword("")}
                        size="xs"
                        type="button"
                        variant="outline"
                      >
                        {tSystem("dictionaries.clearSearch")}
                      </Button>
                    </EmptyContent>
                  ) : null}
                </Empty>
              ) : (
                dictTypes.map((dict) => {
                  const isSelected = selectedType?.id === dict.id;
                  const isActive = dict.status === "active";
                  return (
                    <button
                      aria-current={isSelected ? "true" : undefined}
                      className={cn(
                        "group flex w-full flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isSelected
                          ? "border-primary/35 bg-primary/[0.06] text-foreground shadow-2xs"
                          : "border-transparent hover:bg-muted/60",
                      )}
                      key={dict.id}
                      onClick={() => {
                        void navigate({
                          search: {
                            ...(keyword ? { keyword } : {}),
                            typeId: dict.id,
                          },
                        });
                      }}
                      ref={isSelected ? selectedButton : undefined}
                      type="button"
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              isActive ? "bg-emerald-500" : "bg-muted-foreground/40",
                            )}
                          />
                          <span className="truncate text-sm font-medium">
                            {getDictionaryText(dict.name, dict.translations, locale)}
                          </span>
                        </div>
                        <span
                          className={cn(
                            "shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums transition-colors",
                            isSelected
                              ? "bg-primary/10 text-primary"
                              : "bg-muted/80 text-muted-foreground group-hover:bg-background",
                          )}
                        >
                          {tSystem("dictionaries.itemTotal", { count: dict.itemCount })}
                        </span>
                      </div>

                      <div className="flex w-full items-center justify-between gap-2 pl-3.5">
                        <code className="truncate font-mono text-[11px] text-muted-foreground">
                          {dict.code}
                        </code>
                        {!isActive ? (
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {tSystem("common.disabled")}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </ScrollArea>
        </aside>

        <section className="space-y-4 rounded-xl border bg-card p-5">
          {selectedType ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-4">
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold tracking-tight">
                      {getDictionaryText(selectedType.name, selectedType.translations, locale)}
                    </h2>
                    <DictTag code={DICT_CODES.COMMON_STATUS} value={selectedType.status} />
                    {isBuiltinSelected ? (
                      <Badge variant="secondary">{tSystem("common.builtIn")}</Badge>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            aria-label={tSystem("dictionaries.copyCode")}
                            className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-xs text-muted-foreground transition-colors hover:border-border hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                            onClick={() => {
                              void handleCopy(
                                `code:${selectedType.code}`,
                                selectedType.code,
                                tSystem("dictionaries.codeCopied", { code: selectedType.code }),
                              );
                            }}
                            type="button"
                          />
                        }
                      >
                        <span>{selectedType.code}</span>
                        <HugeiconsIcon
                          aria-hidden="true"
                          className={cn(
                            "size-3",
                            copiedToken === `code:${selectedType.code}` && "text-emerald-600",
                          )}
                          icon={
                            copiedToken === `code:${selectedType.code}` ? Tick02Icon : Copy01Icon
                          }
                          strokeWidth={1.8}
                        />
                      </TooltipTrigger>
                      <TooltipContent>{tSystem("dictionaries.copyCode")}</TooltipContent>
                    </Tooltip>
                  </div>

                  {selectedType.remark ? (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {selectedType.remark}
                    </p>
                  ) : null}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Can permission={PERMISSIONS.SYSTEM_DICT_UPDATE}>
                    <Button
                      onClick={() => {
                        setEditingType(selectedType);
                        setTypeDialogOpen(true);
                      }}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <HugeiconsIcon
                        aria-hidden="true"
                        className="size-3.5"
                        icon={PencilEdit02Icon}
                        strokeWidth={1.8}
                      />
                      {tSystem("dictionaries.editDictionary")}
                    </Button>
                  </Can>

                  {!isBuiltinSelected ? (
                    <Can permission={PERMISSIONS.SYSTEM_DICT_DELETE}>
                      <Button
                        className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
                        onClick={() =>
                          deleteConfirm.request({ kind: "type", target: selectedType })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <HugeiconsIcon
                          aria-hidden="true"
                          className="size-3.5"
                          icon={Delete02Icon}
                          strokeWidth={1.8}
                        />
                        {tSystem("common.delete")}
                      </Button>
                    </Can>
                  ) : null}

                  <Can permission={PERMISSIONS.SYSTEM_DICT_CREATE}>
                    {isBuiltinComplete ? (
                      <Tooltip>
                        <TooltipTrigger render={<span className="inline-flex" />}>
                          {createItemButton}
                        </TooltipTrigger>
                        <TooltipContent>
                          {tSystem("dictionaries.builtinCompleteHint")}
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      createItemButton
                    )}
                  </Can>
                </div>
              </div>

              {builtinValues ? (
                <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  <HugeiconsIcon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                    icon={InformationCircleIcon}
                    strokeWidth={1.8}
                  />
                  <p className="leading-relaxed">
                    {tSystem("dictionaries.builtinValues", { values: builtinValues.join(", ") })}
                  </p>
                </div>
              ) : null}

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    {tSystem("dictionaries.itemListTitle")}
                  </h3>
                  {!itemsQuery.isPending && !itemsQuery.isError ? (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {tSystem("dictionaries.itemTotal", { count: dictItems.length })}
                    </span>
                  ) : null}
                </div>

                <div className="overflow-hidden rounded-lg border">
                  <Table>
                    <TableHeader className="bg-muted/50 text-xs text-muted-foreground">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="h-9 px-3.5">
                          {tSystem("dictionaries.label")}
                        </TableHead>
                        <TableHead className="h-9 px-3.5">
                          {tSystem("dictionaries.value")}
                        </TableHead>
                        <TableHead className="h-9 px-3.5">{tSystem("common.sort")}</TableHead>
                        <TableHead className="h-9 px-3.5">{tSystem("common.default")}</TableHead>
                        <TableHead className="h-9 px-3.5">{tSystem("common.status")}</TableHead>
                        <TableHead className="h-9 px-3.5">{tSystem("common.notes")}</TableHead>
                        <TableHead className="h-9 px-3.5 text-right">
                          {tSystem("common.actions")}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {itemsQuery.isPending ? (
                        ITEM_SKELETON_KEYS.map((skeletonKey) => (
                          <TableRow key={skeletonKey}>
                            <TableCell className="px-3.5 py-2.5">
                              <Skeleton className="h-5 w-14 rounded-full" />
                            </TableCell>
                            <TableCell className="px-3.5 py-2.5">
                              <Skeleton className="h-4 w-20" />
                            </TableCell>
                            <TableCell className="px-3.5 py-2.5">
                              <Skeleton className="h-4 w-8" />
                            </TableCell>
                            <TableCell className="px-3.5 py-2.5">
                              <Skeleton className="h-4 w-8" />
                            </TableCell>
                            <TableCell className="px-3.5 py-2.5">
                              <Skeleton className="h-5 w-12 rounded-full" />
                            </TableCell>
                            <TableCell className="px-3.5 py-2.5">
                              <Skeleton className="h-4 w-24" />
                            </TableCell>
                            <TableCell className="px-3.5 py-2.5 text-right">
                              <Skeleton className="ml-auto h-6 w-10 rounded-md" />
                            </TableCell>
                          </TableRow>
                        ))
                      ) : itemsQuery.isError ? (
                        <TableRow>
                          <TableCell
                            aria-label={tSystem("dictionaries.itemLoadFailedTitle")}
                            className="p-4"
                            colSpan={7}
                          >
                            <QueryErrorAlert
                              message={tSystem("dictionaries.itemLoadFailed")}
                              onRetry={() => void itemsQuery.refetch()}
                            />
                          </TableCell>
                        </TableRow>
                      ) : dictItems.length === 0 ? (
                        <TableRow className="hover:bg-transparent">
                          <TableCell className="p-6" colSpan={7}>
                            <Empty className="gap-3 p-4">
                              <EmptyHeader className="gap-1.5">
                                <EmptyDescription className="text-xs">
                                  {tSystem("dictionaries.emptyItems")}
                                </EmptyDescription>
                              </EmptyHeader>
                              {!isBuiltinComplete ? (
                                <Can permission={PERMISSIONS.SYSTEM_DICT_CREATE}>
                                  <EmptyContent>
                                    <Button
                                      onClick={openCreateItemDialog}
                                      size="sm"
                                      type="button"
                                      variant="outline"
                                    >
                                      <HugeiconsIcon
                                        aria-hidden="true"
                                        className="size-3.5"
                                        icon={Add01Icon}
                                        strokeWidth={2}
                                      />
                                      {tSystem("dictionaries.createItem")}
                                    </Button>
                                  </EmptyContent>
                                </Can>
                              ) : null}
                            </Empty>
                          </TableCell>
                        </TableRow>
                      ) : (
                        dictItems.map((item) => {
                          const valueToken = `value:${item.id}`;
                          const isValueCopied = copiedToken === valueToken;
                          return (
                            <TableRow key={item.id}>
                              <TableCell className="px-3.5 py-2.5">
                                <DictBadge variant={item.tagVariant}>
                                  {getDictionaryText(item.label, item.translations, locale)}
                                </DictBadge>
                              </TableCell>
                              <TableCell className="px-3.5 py-2.5">
                                <button
                                  aria-label={tSystem("dictionaries.copyValue")}
                                  className="group/copy -mx-1.5 inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                                  onClick={() => {
                                    void handleCopy(
                                      valueToken,
                                      item.value,
                                      tSystem("dictionaries.valueCopied", { value: item.value }),
                                    );
                                  }}
                                  title={tSystem("dictionaries.copyValue")}
                                  type="button"
                                >
                                  <span>{item.value}</span>
                                  <HugeiconsIcon
                                    aria-hidden="true"
                                    className={cn(
                                      "size-3 transition-opacity",
                                      isValueCopied
                                        ? "text-emerald-600 opacity-100"
                                        : "opacity-0 group-hover/copy:opacity-100 group-focus-visible/copy:opacity-100",
                                    )}
                                    icon={isValueCopied ? Tick02Icon : Copy01Icon}
                                    strokeWidth={1.8}
                                  />
                                </button>
                              </TableCell>
                              <TableCell className="px-3.5 py-2.5 text-xs text-muted-foreground tabular-nums">
                                {item.sortOrder}
                              </TableCell>
                              <TableCell className="px-3.5 py-2.5 text-xs">
                                {item.isDefault ? (
                                  <Badge variant="secondary">{tSystem("common.default")}</Badge>
                                ) : (
                                  <span className="text-muted-foreground/50">—</span>
                                )}
                              </TableCell>
                              <TableCell className="px-3.5 py-2.5">
                                <DictTag code={DICT_CODES.COMMON_STATUS} value={item.status} />
                              </TableCell>
                              <TableCell className="max-w-[240px] px-3.5 py-2.5 text-xs text-muted-foreground">
                                {item.remark ? (
                                  <span className="block truncate" title={item.remark}>
                                    {item.remark}
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground/50">—</span>
                                )}
                              </TableCell>
                              <TableCell
                                aria-label={tSystem("dictionaries.itemActions")}
                                className="px-3.5 py-2.5 text-right"
                              >
                                <DataTableRowActions
                                  actions={[
                                    {
                                      id: "edit",
                                      label: tSystem("common.edit"),
                                      hidden: !canUpdateDict,
                                      disabled:
                                        builtinValues && !builtinValues.includes(item.value),
                                      onSelect: (target) => {
                                        setEditingItem(target);
                                        setItemDialogOpen(true);
                                      },
                                    },
                                    { type: "separator" },
                                    {
                                      id: "delete",
                                      label: tSystem("common.delete"),
                                      menuIcon: rowActionIcons.delete,
                                      hidden: !canDeleteDict || builtinValues !== undefined,
                                      destructive: true,
                                      onSelect: (target) =>
                                        deleteConfirm.request({
                                          kind: "item",
                                          dictTypeId: selectedType.id,
                                          target,
                                        }),
                                    },
                                  ]}
                                  maxInline={1}
                                  row={item}
                                />
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
              </div>
            </>
          ) : (
            <Empty className="py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HugeiconsIcon aria-hidden="true" icon={BookBookmark01Icon} strokeWidth={1.8} />
                </EmptyMedia>
                <EmptyDescription>{tSystem("dictionaries.selectDictionary")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </section>
      </div>

      <DictTypeFormDialog
        editing={editingType}
        onOpenChange={setTypeDialogOpen}
        open={typeDialogOpen}
      />

      <DictItemFormDialog
        dictType={selectedType ?? null}
        missingValues={missingValues}
        editing={editingItem}
        onOpenChange={setItemDialogOpen}
        open={itemDialogOpen}
      />

      <ConfirmActionDialog
        confirmText={tSystem("common.deleteConfirm")}
        controller={deleteConfirm}
        description={(target) =>
          target.kind === "type"
            ? tSystem("dictionaries.deleteDescription", {
                name: getDictionaryText(target.target.name, target.target.translations, locale),
              })
            : tSystem("dictionaries.deleteItemDescription", {
                label: getDictionaryText(target.target.label, target.target.translations, locale),
                value: target.target.value,
              })
        }
        onConfirm={(target, run) => {
          if (target.kind === "type") {
            const item = target.target;
            return run(
              (api) =>
                api.DELETE("/api/dictionaries/{id}", {
                  params: { path: { id: item.id } },
                }),
              {
                fallbackError: tSystem("dictionaries.deleteFailed"),
                successMessage: tSystem("dictionaries.deleted", { name: item.name }),
                invalidateKeys: INVALIDATE_SCOPES.dictionaryTypes,
                onSuccess: () => {
                  if (search.typeId === item.id) {
                    void navigate({ search: keyword ? { keyword } : {} });
                  }
                },
              },
            );
          }

          return run(
            (api) =>
              api.DELETE("/api/dictionaries/{typeId}/items/{itemId}", {
                params: { path: { typeId: target.dictTypeId, itemId: target.target.id } },
              }),
            {
              fallbackError: tSystem("dictionaries.deleteItemFailed"),
              successMessage: tSystem("dictionaries.itemDeleted", {
                label: getDictionaryText(target.target.label, target.target.translations, locale),
              }),
              invalidateKeys: INVALIDATE_SCOPES.dictionaryItems,
            },
          );
        }}
        title={(target) =>
          target.kind === "type"
            ? tSystem("dictionaries.delete")
            : tSystem("dictionaries.deleteItem")
        }
      />
    </AdminPage>
  );
}
