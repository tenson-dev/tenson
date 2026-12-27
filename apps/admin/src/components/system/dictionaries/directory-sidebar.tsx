import { BookBookmark01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DataTableSearchInput } from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@tenson/ui/components/empty";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useEffect, useRef } from "react";
import { useLocale, useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { getDictionaryText } from "../../../lib/table/dict";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import type { DictTypeItem } from "../dictionary-modals";

const EMPTY_TYPES: DictTypeItem[] = [];
const MAX_AUTO_FETCH_PAGES = 20;
const DIRECTORY_SKELETON_KEYS = ["a", "b", "c", "d", "e"] as const;

export function useDictionaryDirectory(
  keyword: string,
  typeId?: number,
  createdType?: DictTypeItem,
) {
  const typesQuery = $api.useInfiniteQuery(
    "get",
    "/api/dictionaries",
    { params: { query: { pageSize: 100, keyword: keyword || undefined } } },
    {
      initialPageParam: 1,
      pageParamName: "page",
      getNextPageParam: ({ page, pageSize, total }) =>
        page * pageSize < total ? page + 1 : undefined,
    },
  );
  const dictTypes = typesQuery.data?.pages.flatMap((page) => page.items) ?? EMPTY_TYPES;
  // 深链接可能指向尚未加载的页，此时不能让用户误编辑首个字典。
  const selectedType =
    typeId === undefined ? dictTypes[0] : dictTypes.find((item) => item.id === typeId);
  const createdMatches = createdType && createdType.id === typeId;
  const { fetchNextPage } = typesQuery;
  const pageCount = typesQuery.data?.pages.length;
  const shouldFindType =
    typeId !== undefined &&
    !selectedType &&
    !createdMatches &&
    typesQuery.hasNextPage &&
    !typesQuery.isFetchingNextPage &&
    !typesQuery.isFetchNextPageError;

  // 无效深链接只查有限页，翻页失败后由用户手动重试。
  useEffect(() => {
    if (shouldFindType && pageCount !== undefined && pageCount < MAX_AUTO_FETCH_PAGES) {
      void fetchNextPage();
    }
  }, [shouldFindType, pageCount, fetchNextPage]);

  // 目录按 ID 升序分页。新字典所在页加载前，直接展示创建响应，不改变分页边界。
  if (createdMatches && !selectedType) {
    return {
      typesQuery,
      dictTypes: [...dictTypes, createdType],
      selectedType: createdType,
      keyword,
      typeId,
    };
  }
  return { typesQuery, dictTypes, selectedType, keyword, typeId };
}

export function DirectorySidebar({
  directory,
  updateKeyword,
  onSelect,
}: {
  directory: ReturnType<typeof useDictionaryDirectory>;
  updateKeyword: (keyword: string) => void;
  onSelect: (id: number) => void;
}) {
  const { typesQuery, dictTypes, selectedType, keyword, typeId } = directory;
  const tSystem = useTranslations("system");
  const locale = useLocale();
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (typeId === selectedType?.id && typeId !== undefined) {
      selectedButton.current?.scrollIntoView({ block: "nearest" });
    }
  }, [typeId, selectedType?.id]);

  return (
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
              : tSystem("dictionaries.totalCount", {
                  count: typesQuery.data?.pages[0]?.total ?? 0,
                })}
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
          ) : typesQuery.isLoadingError ? (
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
                  <HugeiconsIcon aria-hidden="true" icon={BookBookmark01Icon} strokeWidth={1.8} />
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
                  onClick={() => onSelect(dict.id)}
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

          {typesQuery.isFetchNextPageError || typesQuery.isRefetchError ? (
            <QueryErrorAlert
              message={tSystem("dictionaries.loadFailed")}
              onRetry={() =>
                void (typesQuery.isFetchNextPageError
                  ? typesQuery.fetchNextPage()
                  : typesQuery.refetch())
              }
            />
          ) : typesQuery.hasNextPage ? (
            <Button
              className="w-full"
              disabled={typesQuery.isFetching}
              onClick={() => void typesQuery.fetchNextPage()}
              size="sm"
              type="button"
              variant="ghost"
            >
              {tSystem(
                typesQuery.isFetchingNextPage ? "dictionaries.loading" : "dictionaries.loadMore",
              )}
            </Button>
          ) : null}
        </div>
      </ScrollArea>
    </aside>
  );
}
