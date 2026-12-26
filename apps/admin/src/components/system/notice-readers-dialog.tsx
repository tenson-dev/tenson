import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { ERROR_CODES } from "@tenson/shared";
import type { DataTableColumnDefList } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";

import { formatApiErrorMessage } from "../../lib/api/api-error";
import { $api } from "../../lib/api/client";
import { useAdminDateTime } from "../../lib/i18n/date";
import { defineTableSearch } from "../../lib/table/table-search";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { ServerDataTable } from "../table/server-data-table";
import type { NoticeItem } from "./notice-modals";

const readersTableSearch = defineTableSearch({});

export function NoticeReadersDialog({
  notice,
  onClose,
}: {
  notice: Pick<NoticeItem, "id" | "title" | "publicationNumber">;
  onClose: () => void;
}) {
  const t = useTranslations("system");
  const formatDateTime = useAdminDateTime();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState(() => readersTableSearch.validateSearch({ pageSize: 10 }));
  const { query, tableState } = readersTableSearch.createControls(search, (update) =>
    setSearch(update),
  );
  const readers = $api.useQuery(
    "get",
    "/api/notices/{id}/readers",
    {
      params: {
        path: { id: notice.id },
        query: { ...query, publicationNumber: notice.publicationNumber },
      },
    },
    // 读者确认或人员可见范围变化后，重新打开明细时不能展示上次查看的名单。
    { gcTime: 0, staleTime: 0, retry: false },
  );
  const unavailable =
    readers.error?.code === ERROR_CODES.NOT_FOUND || readers.error?.code === ERROR_CODES.CONFLICT;
  useEffect(() => {
    if (unavailable) void queryClient.invalidateQueries({ queryKey: ["get", "/api/notices"] });
  }, [queryClient, unavailable]);

  const columns: DataTableColumnDefList<ApiComponents["schemas"]["NoticeReader"]> = [
    {
      accessorKey: "name",
      header: t("users.displayName"),
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-1.5">
          <span>{row.original.name}</span>
          {row.original.userArchived ? (
            <DictBadge variant="secondary">{t("notices.archivedReader")}</DictBadge>
          ) : null}
        </span>
      ),
    },
    { accessorKey: "username", header: t("users.loginUsername") },
    {
      accessorKey: "readAt",
      header: t("notices.firstReadAt"),
      cell: ({ row }) => formatDateTime(row.original.readAt),
    },
  ];
  const page = readers.isError ? undefined : readers.data;
  const summary = page ? (
    <div className="space-y-1">
      <p className="font-medium">{t("notices.readerSummary", { count: page.readCount })}</p>
      {page.scopeLimited ? (
        <p className="text-xs text-muted-foreground">
          {t("notices.readerScope", { count: page.total })}
        </p>
      ) : null}
    </div>
  ) : null;
  const loadFailed = t("notices.readersLoadFailed");
  const errorMessage = readers.isError
    ? formatApiErrorMessage(readers.error, loadFailed)
    : loadFailed;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-dvh flex-col gap-4 sm:max-w-3xl">
        <DialogHeader className="pr-8">
          <DialogTitle>{t("notices.readerDetails")}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{notice.title}</DialogDescription>
        </DialogHeader>
        <ScrollArea className="min-h-0">
          {unavailable ? (
            <QueryErrorAlert message={errorMessage} />
          ) : page?.total === 0 ? (
            <>
              {summary}
              <output className="mt-3 block rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">
                {page.readCount === 0 ? t("notices.noReaders") : t("notices.noVisibleReaders")}
              </output>
            </>
          ) : (
            <ServerDataTable
              columns={columns}
              data={page?.items}
              enableSorting={false}
              errorMessage={errorMessage}
              getRowId={(row) => row.userId}
              isError={readers.isError}
              loading={readers.isPending}
              onRetry={() => void readers.refetch()}
              preferenceKey="notice-readers"
              showViewOptions={false}
              tableState={tableState}
              toolbar={summary}
              total={page?.total}
            />
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
