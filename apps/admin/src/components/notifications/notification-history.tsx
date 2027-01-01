import { type DataTableColumnDefList, DataTableFacetedFilter } from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { useAdminDateTime } from "../../lib/i18n/date";
import { defineTableSearch, enumFilter, stringFilter } from "../../lib/table/table-search";
import { AdminPage, ServerDataTable } from "../table/server-data-table";
import { MarkAllRead, useGroupLabel } from "./notification-inbox";
import {
  type NotificationItem,
  notificationLabel,
  NotificationSeverityBadge,
  useNotificationReader,
} from "./notification-reader";

export const notificationHistorySearch = defineTableSearch({
  columnFilters: ["status", "group"],
  filters: { keyword: stringFilter, group: stringFilter, status: enumFilter(["unread", "read"]) },
});

type HistoryControls = ReturnType<typeof notificationHistorySearch.createControls>;

export function NotificationHistory({
  readOnly,
  query: { status, ...query },
  tableState,
}: HistoryControls & { readOnly: boolean }) {
  const t = useTranslations("notification");
  const notice = useTranslations("notice");
  const label = useGroupLabel();
  const formatDate = useAdminDateTime();
  const reader = useNotificationReader(readOnly);
  const inbox = $api.useQuery("get", "/api/notifications", {
    params: { query: { ...query, readStatus: status } },
  });
  const columns: DataTableColumnDefList<NotificationItem> = [
    {
      accessorKey: "title",
      header: t("subject"),
      size: 360,
      cell: ({ row: { original: item } }) => (
        <Button
          variant="link"
          size={null}
          className="inline-block max-w-full truncate text-start"
          type="button"
          aria-label={notificationLabel(item)}
          onClick={() => void reader.open(item)}
        >
          {item.title}
        </Button>
      ),
    },
    {
      accessorKey: "severity",
      header: t("severity"),
      size: 100,
      cell: ({ row }) => <NotificationSeverityBadge severity={row.original.severity} />,
    },
    {
      accessorKey: "group",
      header: t("group"),
      size: 120,
      cell: ({ row }) => (row.original.group ? label(row.original.group) : "—"),
    },
    {
      id: "status",
      accessorKey: "readAt",
      header: t("readStatus"),
      size: 100,
      cell: ({ row }) => (row.original.readAt ? notice("read") : notice("unread")),
    },
    {
      accessorKey: "createdAt",
      header: t("received"),
      size: 180,
      cell: ({ row }) => formatDate(row.original.createdAt),
    },
  ];
  return (
    <AdminPage
      title={t("history")}
      actions={
        !readOnly && <MarkAllRead group={query.group} disabled={!inbox.data?.scopedUnreadCount} />
      }
    >
      <ServerDataTable
        columns={columns}
        data={inbox.data?.items}
        total={inbox.data?.total}
        loading={inbox.isPending}
        isError={inbox.isError}
        onRetry={() => void inbox.refetch()}
        errorMessage={t("loadFailed")}
        getRowId={(row) => row.id}
        tableState={tableState}
        enableSorting={false}
        onRowClick={(row) => void reader.open(row.original)}
        searchAriaLabel={t("search")}
        searchPlaceholder={t("search")}
        filters={
          <>
            <DataTableFacetedFilter
              title={t("readStatus")}
              columnId="status"
              options={[
                { value: "unread", label: notice("unread") },
                { value: "read", label: notice("read") },
              ]}
              selectionMode="single"
              showCounts={false}
            />
            <DataTableFacetedFilter
              title={t("group")}
              columnId="group"
              options={(inbox.data?.groups ?? []).map((value) => ({ value, label: label(value) }))}
              selectionMode="single"
              showCounts={false}
            />
          </>
        }
      />
      {reader.dialog}
    </AdminPage>
  );
}
