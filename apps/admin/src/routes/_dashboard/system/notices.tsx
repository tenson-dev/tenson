import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  DICT_CODES,
  NOTICE_STATUSES,
  NOTICE_STATUS_VALUES,
  NOTICE_TYPE_VALUES,
  PERMISSIONS,
} from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useRegisterAgentPageContext } from "../../../components/agent/chat/page-context";
import { Can } from "../../../components/auth/can";
import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import {
  NoticePreviewDialog,
  preloadNoticePreview,
} from "../../../components/notices/notice-preview-dialog";
import { NoticeStatusBadge } from "../../../components/notices/notice-status-badge";
import {
  NoticeFormDialog,
  type NoticeItem,
  preloadNoticeEditor,
} from "../../../components/system/notice-modals";
import { NoticeReadersDialog } from "../../../components/system/notice-readers-dialog";
import { DataTableDictionaryFilter } from "../../../components/table/data-table-dictionary-filter";
import { DictTag } from "../../../components/table/dict-tag";
import { rowActionIcons } from "../../../components/table/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api/client";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { noticeWriteParams, useNoticeWriteOptions } from "../../../lib/notices/write";
import { defineTableSearch, enumFilter, stringFilter } from "../../../lib/table/table-search";

const noticeRowLabel = (notice: NoticeItem) => `${notice.title} (#${notice.id})`;

const noticeTypeFilter = enumFilter(NOTICE_TYPE_VALUES);
const noticeStatusFilter = enumFilter(NOTICE_STATUS_VALUES);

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
  const tNotice = useTranslations("notice");
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canUpdateNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_UPDATE);
  const canPublishNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_PUBLISH);
  const canDeleteNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_DELETE);
  const { query, tableState } = noticesTableSearch.createControls(rawSearch, (update, replace) => {
    void navigate({ search: update, replace });
  });
  useRegisterAgentPageContext({
    pageKey: "system.notices",
    title: tSystem("notices.title"),
    filters: {
      keyword: rawSearch.keyword,
      noticeType: rawSearch.noticeType,
      status: rawSearch.status,
    },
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
  const publishConfirm = useConfirmAction<NoticeItem>();
  const writeOptions = useNoticeWriteOptions();

  const publicationActions = {
    draft: { label: tSystem("notices.publish"), description: "notices.publishDescription" },
    published: { label: tSystem("notices.withdraw"), description: "notices.withdrawDescription" },
    revoked: { label: tSystem("notices.republish"), description: "notices.republishDescription" },
  } as const;
  const publicationLabel = (notice: NoticeItem) => publicationActions[notice.status].label;

  function preview(notice: NoticeItem) {
    setPreviewTarget(notice);
    setPreviewOpen(true);
  }

  const readerCount = (count: number) => tSystem("notices.numberOfReaders", { count });
  const columns: DataTableColumnDefList<NoticeItem> = [
    {
      accessorKey: "title",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("notices.titleField")} />
      ),
      meta: { label: tSystem("notices.titleField") },
      cell: ({ row }) => (
        <div className="grid justify-items-start gap-0.5">
          <Button
            size={null}
            variant={null}
            aria-label={tSystem("notices.preview", { name: noticeRowLabel(row.original) })}
            className="block max-w-md truncate rounded-none border-0 text-left font-medium text-foreground transition-none hover:text-primary hover:underline focus-visible:[box-shadow:none]! focus-visible:[outline-style:revert] active:not-aria-[haspopup]:translate-y-0"
            onClick={() => preview(row.original)}
            onFocus={preloadNoticePreview}
            onPointerEnter={preloadNoticePreview}
            title={row.original.title}
            type="button"
          >
            {row.original.title}
          </Button>
          <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>
              {tNotice("createdBy", { name: row.original.createdByName ?? tNotice("noRecord") })}
            </span>
            {row.original.createdByArchived ? (
              <DictBadge variant="secondary">{tNotice("archivedUser")}</DictBadge>
            ) : null}
          </span>
        </div>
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
      cell: ({ row }) => <NoticeStatusBadge status={row.original.status} />,
    },
    {
      accessorKey: "readCount",
      header: tSystem("notices.readerCount"),
      meta: {
        getCellAriaLabel: (count) =>
          typeof count === "number"
            ? `${tSystem("notices.readerCount")} ${readerCount(count)}`
            : undefined,
      },
      enableSorting: false,
      cell: ({ row }) =>
        row.original.readCount === null ? (
          "—"
        ) : (
          <Button
            aria-label={`${readerCount(row.original.readCount)} · ${noticeRowLabel(row.original)}`}
            className="px-0"
            onClick={() => setReadersTarget(row.original)}
            size="sm"
            title={tSystem("notices.readerDetails")}
            type="button"
            variant="link"
          >
            {readerCount(row.original.readCount)}
          </Button>
        ),
    },
    {
      accessorKey: "publishedAt",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("notices.publishedAt")} />
      ),
      meta: { label: tSystem("notices.publishedAt") },
      cell: ({ row: { original: notice } }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          {notice.status === NOTICE_STATUSES.DRAFT ? (
            tSystem("notices.notPublished")
          ) : (
            <>
              <div className="tabular-nums">
                {notice.publishedAt ? formatDateTime(notice.publishedAt) : tNotice("noRecord")}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span>
                  {tNotice("publishedBy", { name: notice.publishedByName ?? tNotice("noRecord") })}
                </span>
                {notice.publishedByArchived ? (
                  <DictBadge variant="secondary">{tNotice("archivedUser")}</DictBadge>
                ) : null}
              </div>
            </>
          )}
        </div>
      ),
    },
    {
      accessorKey: "revokedAt",
      header: tSystem("notices.revokedAt"),
      enableSorting: false,
      cell: ({ row: { original: notice } }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          {notice.status === NOTICE_STATUSES.REVOKED ? (
            <>
              <div className="tabular-nums">
                {notice.revokedAt ? formatDateTime(notice.revokedAt) : tNotice("noRecord")}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span>
                  {tNotice("revokedBy", { name: notice.revokedByName ?? tNotice("noRecord") })}
                </span>
                {notice.revokedByArchived ? (
                  <DictBadge variant="secondary">{tNotice("archivedUser")}</DictBadge>
                ) : null}
              </div>
            </>
          ) : (
            "—"
          )}
        </div>
      ),
    },
    createActionsColumn<NoticeItem>({
      rowLabel: ({ original }) => noticeRowLabel(original),
      header: tSystem("common.actions"),
      maxInline: 2,
      actions: (targetRow) => {
        const notice = targetRow.original;
        const isPublished = notice.status === NOTICE_STATUSES.PUBLISHED;
        return [
          {
            id: "view",
            label: tSystem("common.view"),
            hidden: !isPublished,
            onSelect: () => preview(notice),
          },
          {
            id: "edit",
            label: tSystem("common.edit"),
            hidden: isPublished || !canUpdateNotice,
            onSelect: () => {
              setEditingNotice(notice);
              setFormOpen(true);
            },
          },
          {
            id: "toggle-publish",
            label: publicationLabel(notice),
            hidden: !canPublishNotice,
            disabled: publishConfirm.pending,
            onSelect: () => publishConfirm.request(notice),
          },
          {
            id: "reader-details",
            label: tSystem("notices.readerDetails"),
            menuIcon: rowActionIcons.readers,
            inline: false,
            hidden: !isPublished,
            onSelect: () => setReadersTarget(notice),
          },
          {
            id: "delete",
            label: tSystem("common.delete"),
            menuIcon: rowActionIcons.delete,
            inline: false,
            hidden: isPublished || !canDeleteNotice,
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
              options={NOTICE_STATUS_VALUES.map((value) => ({ value, label: tNotice(value) }))}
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
        controller={publishConfirm}
        title={publicationLabel}
        confirmText={publicationLabel}
        description={(target) =>
          tSystem(publicationActions[target.status].description, { title: target.title })
        }
        variant={(target) =>
          target.status === NOTICE_STATUSES.PUBLISHED ? "destructive" : "default"
        }
        onConfirm={(target, run) => {
          const withdrawing = target.status === NOTICE_STATUSES.PUBLISHED;
          const params = noticeWriteParams(target);
          return run(
            (api) =>
              withdrawing
                ? api.POST("/api/notices/{id}/revoke", { params })
                : api.POST("/api/notices/{id}/publish", { params }),
            {
              ...writeOptions,
              fallbackError: tSystem(
                withdrawing ? "notices.withdrawFailed" : "notices.publishFailed",
              ),
              successMessage: tSystem(withdrawing ? "notices.withdrawn" : "notices.published", {
                title: target.title,
              }),
            },
          );
        }}
      />

      <ConfirmActionDialog
        confirmText={tSystem("common.deleteConfirm")}
        controller={deleteConfirm}
        description={(target) => tSystem("notices.deleteDescription", { title: target.title })}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/notices/{id}", {
                params: noticeWriteParams(target),
              }),
            {
              fallbackError: tSystem("notices.deleteFailed"),
              successMessage: tSystem("notices.deleted", { title: target.title }),
              ...writeOptions,
            },
          )
        }
        title={tSystem("notices.delete")}
      />
    </AdminPage>
  );
}
