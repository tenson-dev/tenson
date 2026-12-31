import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type DataTableColumnDefList, DataTableFacetedFilter } from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import { useTranslations } from "use-intl";

import { MarkAllRead, useGroupLabel } from "../../components/notifications/notification-inbox";
import {
  type NotificationItem,
  notificationLabel,
  notificationPanelClass,
  NotificationSeverityBadge,
  useNotificationReader,
} from "../../components/notifications/notification-reader";
import { AdminPage, ServerDataTable } from "../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { $api } from "../../lib/api/client";
import { useAdminDateTime } from "../../lib/i18n/date";
import { defineTableSearch, enumFilter, stringFilter } from "../../lib/table/table-search";

const historySearch = defineTableSearch({
  columnFilters: ["status", "group"],
  filters: { keyword: stringFilter, group: stringFilter, status: enumFilter(["unread"]) },
});

export const Route = createFileRoute("/_dashboard/notifications")({
  validateSearch: historySearch.validateSearch,
  staticData: { breadcrumb: "notification.history" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "notification.history") }],
  }),
  component: NotificationHistoryPage,
});

function NotificationHistoryPage() {
  const t = useTranslations("notification");
  const notice = useTranslations("notice");
  const label = useGroupLabel();
  const formatDate = useAdminDateTime();
  const readOnly = !!Route.useRouteContext().session.impersonatedBy;
  const reader = useNotificationReader(readOnly);
  const navigate = useNavigate({ from: Route.fullPath });
  const {
    query: { status, ...query },
    tableState,
  } = historySearch.createControls(Route.useSearch(), (update, replace) => {
    void navigate({ search: update, replace });
  });
  const inbox = $api.useQuery("get", "/api/notifications", {
    params: { query: { ...query, unreadOnly: status === "unread" ? "true" : undefined } },
  });
  const columns: DataTableColumnDefList<NotificationItem> = [
    {
      accessorKey: "title",
      header: t("subject"),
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
      cell: ({ row }) => <NotificationSeverityBadge severity={row.original.severity} />,
    },
    {
      accessorKey: "group",
      header: t("group"),
      cell: ({ row }) => (row.original.group ? label(row.original.group) : "—"),
    },
    {
      id: "status",
      accessorKey: "readAt",
      header: t("readStatus"),
      cell: ({ row }) => (row.original.readAt ? notice("read") : notice("unread")),
    },
    {
      accessorKey: "createdAt",
      header: t("received"),
      cell: ({ row }) => formatDate(row.original.createdAt),
    },
  ];
  return (
    <AdminPage
      className={notificationPanelClass}
      title={t("history")}
      actions={!readOnly && <MarkAllRead group={query.group} disabled={!inbox.data?.unreadCount} />}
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
              options={[{ value: "unread", label: notice("unread") }]}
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
