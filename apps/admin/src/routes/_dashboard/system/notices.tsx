import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { DICT_CODES, NOTICE_STATUSES, NOTICE_TYPE_VALUES, PERMISSIONS } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import {
  NoticePreviewDialog,
  preloadNoticePreview,
} from "../../../components/notice-preview-dialog";
import { rowActionIcons } from "../../../components/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import {
  NoticeFormDialog,
  type NoticeItem,
  preloadNoticeEditor,
} from "../../../components/system/notice-modals";
import { NoticeReadersDialog } from "../../../components/system/notice-readers-dialog";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import { defineTableSearch, enumFilter, stringFilter } from "../../../lib/table-search";

const noticeTypeFilter = enumFilter(NOTICE_TYPE_VALUES);
const noticeStatusFilter = enumFilter(["draft", "published"] as const);

const noticesTableSearch = defineTableSearch({
  sortBy: ["title", "publishedAt", "createdAt", "updatedAt", "id"] as const,
  columnFilters: ["noticeType", "status"],
  filters: {
    keyword: stringFilter,
    noticeType: noticeTypeFilter,
    status: noticeStatusFilter,
  },
});

export const Route = createFileRoute("/_dashboard/system/notices")({
  validateSearch: noticesTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_NOTICE_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.notices.title") }],
  }),
  component: NoticesPage,
});

function NoticesPage() {
  const tSystem = useTranslations("system");
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canUpdateNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_UPDATE);
  const canPublishNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_PUBLISH);
  const canDeleteNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_DELETE);
  const { query, tableState } = noticesTableSearch.createControls(rawSearch, (update, replace) => {
    void navigate({ search: update, replace });
  });

  const noticesQuery = $api.useQuery("get", "/api/notices", {
    params: { query },
  });

  const [formOpen, setFormOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState<NoticeItem | null>(null);
  const [previewTarget, setPreviewTarget] = useState<NoticeItem | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [readersTarget, setReadersTarget] = useState<NoticeItem | null>(null);

  const deleteConfirm = useConfirmAction<NoticeItem>();
  const publishAction = useApiAction();

  const handleTogglePublish = async (notice: NoticeItem) => {
    if (notice.status === NOTICE_STATUSES.PUBLISHED) {
      await publishAction.run(
        (api) =>
          api.POST("/api/notices/{id}/revoke", {
            params: { path: { id: notice.id } },
          }),
        {
          fallbackError: tSystem("notices.withdrawFailed"),
          successMessage: tSystem("notices.withdrawn", { title: notice.title }),
          invalidateKeys: INVALIDATE_SCOPES.notices,
        },
      );
      return;
    }

    await publishAction.run(
      (api) =>
        api.POST("/api/notices/{id}/publish", {
          params: { path: { id: notice.id } },
        }),
      {
        fallbackError: tSystem("notices.publishFailed"),
        successMessage: tSystem("notices.published", { title: notice.title }),
        invalidateKeys: INVALIDATE_SCOPES.notices,
      },
    );
  };

  const columns: DataTableColumnDefList<NoticeItem> = [
    {
      accessorKey: "title",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("notices.titleField")} />
      ),
      meta: { label: tSystem("notices.titleField") },
      cell: ({ row }) => (
        <button
          className="max-w-md truncate text-left font-medium text-foreground hover:text-primary hover:underline"
          onClick={() => {
            setPreviewTarget(row.original);
            setPreviewOpen(true);
          }}
          onFocus={preloadNoticePreview}
          onPointerEnter={preloadNoticePreview}
          title={row.original.title}
          type="button"
        >
          {row.original.title}
        </button>
      ),
    },
    {
      accessorKey: "noticeType",
      header: tSystem("common.type"),
      enableSorting: false,
      cell: ({ row }) => <DictTag code={DICT_CODES.NOTICE_TYPE} value={row.original.noticeType} />,
    },
    {
      accessorKey: "status",
      header: tSystem("notices.publicationStatus"),
      enableSorting: false,
      cell: ({ row }) => (
        <DictBadge
          variant={row.original.status === NOTICE_STATUSES.PUBLISHED ? "success" : "secondary"}
        >
          {row.original.status === NOTICE_STATUSES.PUBLISHED
            ? tSystem("common.published")
            : tSystem("common.draft")}
        </DictBadge>
      ),
    },
    {
      accessorKey: "readCount",
      header: tSystem("notices.readerCount"),
      enableSorting: false,
      cell: ({ row }) =>
        row.original.readCount === null ? (
          "—"
        ) : (
          <Button
            className="px-0"
            onClick={() => setReadersTarget(row.original)}
            size="sm"
            title={tSystem("notices.readerDetails")}
            type="button"
            variant="link"
          >
            {tSystem("notices.numberOfReaders", { count: row.original.readCount })}
          </Button>
        ),
    },
    {
      accessorKey: "publishedAt",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("notices.publishedAt")} />
      ),
      meta: { label: tSystem("notices.publishedAt") },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>
            {row.original.publishedAt
              ? formatDateTime(row.original.publishedAt)
              : tSystem("notices.notPublished")}
          </div>
          {row.original.createdByName ? (
            <div className="text-[11px]">
              {tSystem("notices.createdBy", { name: row.original.createdByName })}
            </div>
          ) : null}
        </div>
      ),
    },
    createActionsColumn<NoticeItem>({
      header: tSystem("common.actions"),
      maxInline: 2,
      actions: (targetRow) => {
        const notice = targetRow.original;
        const isPublished = notice.status === NOTICE_STATUSES.PUBLISHED;
        return [
          {
            id: "preview",
            label: tSystem("common.preview"),
            onSelect: () => {
              setPreviewTarget(notice);
              setPreviewOpen(true);
            },
          },
          {
            id: "edit",
            label: tSystem("common.edit"),
            hidden: !canUpdateNotice,
            onSelect: () => {
              setEditingNotice(notice);
              setFormOpen(true);
            },
          },
          {
            id: "toggle-publish",
            label: isPublished ? tSystem("notices.withdraw") : tSystem("notices.publish"),
            menuIcon: isPublished ? rowActionIcons.withdraw : rowActionIcons.publish,
            hidden: !canPublishNotice,
            disabled: publishAction.pending,
            onSelect: () => void handleTogglePublish(notice),
          },
          {
            id: "reader-details",
            label: tSystem("notices.readerDetails"),
            menuIcon: rowActionIcons.readers,
            inline: false,
            hidden: !isPublished,
            onSelect: () => setReadersTarget(notice),
          },
          { type: "separator" },
          {
            id: "delete",
            label: tSystem("common.delete"),
            menuIcon: rowActionIcons.delete,
            hidden: !canDeleteNotice,
            destructive: true,
            onSelect: () => deleteConfirm.request(notice),
          },
        ];
      },
    }),
  ];

  return (
    <AdminPage
      actions={
        <Can permission={PERMISSIONS.SYSTEM_NOTICE_CREATE}>
          <Button
            onClick={() => {
              setEditingNotice(null);
              setFormOpen(true);
            }}
            onFocus={preloadNoticeEditor}
            onPointerEnter={preloadNoticeEditor}
            size="sm"
            type="button"
          >
            {tSystem("notices.create")}
          </Button>
        </Can>
      }
      description={tSystem("notices.description")}
      title={tSystem("notices.title")}
    >
      <ServerDataTable
        columns={columns}
        data={noticesQuery.data?.items}
        errorMessage={tSystem("notices.loadFailed")}
        filters={
          <>
            <DataTableDictionaryFilter
              code={DICT_CODES.NOTICE_TYPE}
              columnId="noticeType"
              title={tSystem("notices.type")}
            />
            <DataTableFacetedFilter
              columnId="status"
              options={[
                { label: tSystem("common.draft"), value: NOTICE_STATUSES.DRAFT },
                { label: tSystem("common.published"), value: NOTICE_STATUSES.PUBLISHED },
              ]}
              selectionMode="single"
              showCounts={false}
              title={tSystem("notices.publicationStatus")}
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={noticesQuery.isError}
        loading={noticesQuery.isPending}
        onRetry={() => void noticesQuery.refetch()}
        searchAriaLabel={tSystem("notices.search")}
        searchPlaceholder={tSystem("notices.searchPlaceholder")}
        tableState={tableState}
        total={noticesQuery.data?.total}
      />

      <NoticeFormDialog editing={editingNotice} onOpenChange={setFormOpen} open={formOpen} />

      {readersTarget ? (
        <NoticeReadersDialog notice={readersTarget} onClose={() => setReadersTarget(null)} />
      ) : null}

      <NoticePreviewDialog
        notice={previewTarget}
        onOpenChange={setPreviewOpen}
        open={previewOpen}
      />

      <ConfirmActionDialog
        confirmText={tSystem("common.deleteConfirm")}
        controller={deleteConfirm}
        description={(target) => tSystem("notices.deleteDescription", { title: target.title })}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/notices/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: tSystem("notices.deleteFailed"),
              successMessage: tSystem("notices.deleted", { title: target.title }),
              invalidateKeys: INVALIDATE_SCOPES.notices,
            },
          )
        }
        title={tSystem("notices.delete")}
      />
    </AdminPage>
  );
}
