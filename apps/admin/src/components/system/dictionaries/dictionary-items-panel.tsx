import {
  Add01Icon,
  BookBookmark01Icon,
  Copy01Icon,
  Delete02Icon,
  InformationCircleIcon,
  PencilEdit02Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DICT_CODES, getBuiltinDictValues, PERMISSIONS } from "@tenson/shared";
import { DataTableRowActions } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@tenson/ui/components/empty";
import { Skeleton } from "@tenson/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tenson/ui/components/table";
import { toast } from "@tenson/ui/components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@tenson/ui/components/tooltip";
import { cn } from "@tenson/ui/lib/utils";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { getDictionaryText } from "../../../lib/table/dict";
import { Can } from "../../auth/can";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { DictTag } from "../../table/dict-tag";
import { rowActionIcons } from "../../table/row-action-icons";
import { type DictDataItem, DictItemFormDialog, type DictTypeItem } from "../dictionary-modals";

const EMPTY_ITEMS: DictDataItem[] = [];
const ITEM_SKELETON_KEYS = ["a", "b", "c"] as const;

type DictDeleteTarget =
  | { kind: "type"; target: DictTypeItem }
  | { kind: "item"; dictTypeId: number; target: DictDataItem };

export function DictionaryItemsPanel({
  selectedType,
  onEdit,
  onDeleted,
}: {
  selectedType: DictTypeItem | undefined;
  onEdit: (type: DictTypeItem) => void;
  onDeleted: (typeId: number) => void;
}) {
  const tSystem = useTranslations("system");
  const locale = useLocale();
  const canUpdateDict = useHasPermission(PERMISSIONS.SYSTEM_DICT_UPDATE);
  const canDeleteDict = useHasPermission(PERMISSIONS.SYSTEM_DICT_DELETE);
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
    <>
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
                        <Button
                          size={null}
                          variant={null}
                          aria-label={tSystem("dictionaries.copyCode")}
                          className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-xs font-normal text-muted-foreground transition-colors hover:border-border hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:not-aria-[haspopup]:translate-y-0"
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
                        icon={copiedToken === `code:${selectedType.code}` ? Tick02Icon : Copy01Icon}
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
                      onEdit(selectedType);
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
                      onClick={() => deleteConfirm.request({ kind: "type", target: selectedType })}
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
                      <TooltipContent>{tSystem("dictionaries.builtinCompleteHint")}</TooltipContent>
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
                              <Button
                                size={null}
                                variant={null}
                                aria-label={tSystem("dictionaries.copyItemValue", {
                                  value: item.value,
                                })}
                                className="group/copy -mx-1.5 inline-flex items-center gap-1.5 rounded border-0 px-1.5 py-0.5 font-mono text-xs font-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:not-aria-[haspopup]:translate-y-0"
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
                              </Button>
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
                                rowLabel={item.value}
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                </Table>
                {!itemsQuery.isPending && !itemsQuery.isError && dictItems.length === 0 ? (
                  <div className="border-t border-border/60 p-6">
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
                  </div>
                ) : null}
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
                onSuccess: () => onDeleted(item.id),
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
    </>
  );
}
