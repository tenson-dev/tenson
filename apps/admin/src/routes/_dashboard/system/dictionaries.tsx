import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { DICT_CODES, getBuiltinDictValues, PERMISSIONS } from "@workspace/shared";
import { DataTableRowActions } from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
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
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { getDictionaryText } from "../../../lib/dict";
import { type ApiQueryKey, INVALIDATE_SCOPES } from "../../../lib/query-keys";

const EMPTY_TYPES: DictTypeItem[] = [];
const EMPTY_ITEMS: DictDataItem[] = [];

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
        const { data, error } = await apiFetchClient.GET("/api/dictionaries", {
          params: { query: { page, pageSize: 100, keyword: keyword || undefined } },
          signal,
        });
        if (error) throw error;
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
  const missingValues = builtinValues?.filter(
    (value) => !dictItems.some((item) => item.value === value),
  );

  const [typeDialogOpen, setTypeDialogOpen] = useState(false);
  const [editingType, setEditingType] = useState<DictTypeItem | null>(null);
  const [itemDialogOpen, setItemDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<DictDataItem | null>(null);

  const deleteConfirm = useConfirmAction<DictDeleteTarget>();
  const refreshAction = useApiAction();

  const handleRefreshCache = async () => {
    await refreshAction.run((api) => api.POST("/api/dictionaries/refresh-cache"), {
      fallbackError: tSystem("dictionaries.refreshFailed"),
      successMessage: (data) =>
        tSystem("dictionaries.refreshed", { count: data?.clearedKeys ?? 0 }),
      invalidateKeys: INVALIDATE_SCOPES.dictionaryLookup,
    });
  };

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
            >
              {tSystem("dictionaries.create")}
            </Button>
          </Can>
        </>
      }
      description={tSystem("dictionaries.description")}
      title={tSystem("dictionaries.title")}
    >
      <div className="grid gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
        <aside className="space-y-3 rounded-xl border bg-card p-4">
          <form
            className="flex items-center gap-2"
            key={keyword}
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              const raw = formData.get("keyword");
              const nextKeyword = typeof raw === "string" ? raw.trim() : "";
              void navigate({ search: nextKeyword ? { keyword: nextKeyword } : {} });
            }}
          >
            <Input
              aria-label={tSystem("dictionaries.search")}
              className="h-8 flex-1 px-2.5 text-xs md:text-xs"
              defaultValue={keyword}
              name="keyword"
              placeholder={tSystem("dictionaries.searchPlaceholder")}
              type="search"
            />
            <Button size="sm" type="submit" variant="outline">
              {tSystem("common.search")}
            </Button>
          </form>

          <div className="max-h-[560px] space-y-1.5 overflow-y-auto">
            {typesQuery.isPending ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                {tSystem("dictionaries.loading")}
              </div>
            ) : typesQuery.isError ? (
              <QueryErrorAlert
                message={tSystem("dictionaries.loadFailed")}
                onRetry={() => void typesQuery.refetch()}
              />
            ) : dictTypes.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                {tSystem("dictionaries.noMatches")}
              </div>
            ) : (
              dictTypes.map((dict) => {
                const isSelected = selectedType?.id === dict.id;
                return (
                  <div
                    className={
                      isSelected
                        ? "rounded-lg border border-primary/40 bg-primary/5 p-2.5 transition-colors"
                        : "rounded-lg border border-transparent p-2.5 transition-colors hover:border-border hover:bg-muted/40"
                    }
                    key={dict.id}
                  >
                    <button
                      aria-current={isSelected ? "true" : undefined}
                      ref={isSelected ? selectedButton : undefined}
                      className="flex w-full items-start justify-between gap-2 text-left"
                      onClick={() => {
                        void navigate({
                          search: {
                            ...(keyword ? { keyword } : {}),
                            typeId: dict.id,
                          },
                        });
                      }}
                      type="button"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="truncate text-sm font-medium">
                          {getDictionaryText(dict.name, dict.translations, locale)}
                        </div>
                        <code className="block truncate text-[11px] text-muted-foreground">
                          {dict.code}
                        </code>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <DictTag code={DICT_CODES.COMMON_STATUS} value={dict.status} />
                        <span className="text-[11px] text-muted-foreground">
                          {tSystem("dictionaries.itemTotal", { count: dict.itemCount })}
                        </span>
                      </div>
                    </button>

                    <div className="mt-2 flex items-center justify-end gap-1 border-t border-border/50 pt-1.5 empty:hidden">
                      <Can permission={PERMISSIONS.SYSTEM_DICT_UPDATE}>
                        <Button
                          onClick={() => {
                            setEditingType(dict);
                            setTypeDialogOpen(true);
                          }}
                          size="xs"
                          type="button"
                          variant="ghost"
                        >
                          {tSystem("common.edit")}
                        </Button>
                      </Can>
                      {getBuiltinDictValues(dict.code) === undefined && (
                        <Can permission={PERMISSIONS.SYSTEM_DICT_DELETE}>
                          <Button
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                            onClick={() => deleteConfirm.request({ kind: "type", target: dict })}
                            size="xs"
                            type="button"
                            variant="ghost"
                          >
                            {tSystem("common.delete")}
                          </Button>
                        </Can>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        <section className="space-y-4 rounded-xl border bg-card p-5">
          {selectedType ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold">
                      {getDictionaryText(selectedType.name, selectedType.translations, locale)}
                    </h2>
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      {selectedType.code}
                    </code>
                    <DictTag code={DICT_CODES.COMMON_STATUS} value={selectedType.status} />
                  </div>
                  {builtinValues ? (
                    <p className="text-xs text-muted-foreground">
                      {tSystem("dictionaries.builtinValues", { values: builtinValues.join(", ") })}
                    </p>
                  ) : null}
                  {selectedType.remark ? (
                    <p className="text-xs text-muted-foreground">{selectedType.remark}</p>
                  ) : null}
                </div>

                <Can permission={PERMISSIONS.SYSTEM_DICT_CREATE}>
                  <Button
                    disabled={
                      itemsQuery.isPending || itemsQuery.isError || missingValues?.length === 0
                    }
                    onClick={() => {
                      setEditingItem(null);
                      setItemDialogOpen(true);
                    }}
                    size="sm"
                    type="button"
                  >
                    {tSystem("dictionaries.createItem")}
                  </Button>
                </Can>
              </div>

              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader className="bg-muted/60 text-xs text-muted-foreground">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-9 px-3.5">{tSystem("dictionaries.label")}</TableHead>
                      <TableHead className="h-9 px-3.5">{tSystem("dictionaries.value")}</TableHead>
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
                      <TableRow>
                        <TableCell
                          className="px-4 py-10 text-center text-sm text-muted-foreground"
                          colSpan={7}
                        >
                          {tSystem("dictionaries.loadingItems")}
                        </TableCell>
                      </TableRow>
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
                      <TableRow>
                        <TableCell
                          className="px-4 py-10 text-center text-sm text-muted-foreground"
                          colSpan={7}
                        >
                          {tSystem("dictionaries.emptyItems")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      dictItems.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell className="px-3.5 py-2.5">
                            <DictBadge variant={item.tagVariant}>
                              {getDictionaryText(item.label, item.translations, locale)}
                            </DictBadge>
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5 font-mono text-xs text-muted-foreground">
                            {item.value}
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5 text-xs text-muted-foreground">
                            {item.sortOrder}
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5 text-xs">
                            {item.isDefault ? (
                              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                                {tSystem("common.default")}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">-</span>
                            )}
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5">
                            <DictTag code={DICT_CODES.COMMON_STATUS} value={item.status} />
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5 text-xs text-muted-foreground">
                            {item.remark ?? "-"}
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
                                  disabled: builtinValues && !builtinValues.includes(item.value),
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
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </>
          ) : (
            <div className="py-16 text-center text-sm text-muted-foreground">
              {tSystem("dictionaries.selectDictionary")}
            </div>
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
