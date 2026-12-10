import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { DICT_CODES, NOTICE_STATUSES, PERMISSIONS } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { useState } from "react";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import {
  NoticeFormDialog,
  type NoticeItem,
  NoticePreviewDialog,
} from "../../../components/system/notice-modals";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import { defineTableSearch, enumFilter, stringFilter } from "../../../lib/table-search";

const noticeTypeFilter = enumFilter(["notice", "announcement"] as const);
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
  component: NoticesPage,
});

function NoticesPage() {
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canUpdateNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_UPDATE);
  const canPublishNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_PUBLISH);
  const canDeleteNotice = useHasPermission(PERMISSIONS.SYSTEM_NOTICE_DELETE);
  const { query, tableState } = noticesTableSearch.createControls(rawSearch, (update) => {
    void navigate({ search: update });
  });

  const noticesQuery = $api.useQuery("get", "/api/notices", {
    params: { query },
  });

  const [formOpen, setFormOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState<NoticeItem | null>(null);
  const [previewTarget, setPreviewTarget] = useState<NoticeItem | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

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
          fallbackError: "撤回通知公告失败",
          successMessage: `已将「${notice.title}」撤回为草稿`,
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
        fallbackError: "发布通知公告失败",
        successMessage: `已发布「${notice.title}」，所有登录用户可见`,
        invalidateKeys: INVALIDATE_SCOPES.notices,
      },
    );
  };

  const columns: DataTableColumnDefList<NoticeItem> = [
    {
      accessorKey: "title",
      header: ({ column }) => <DataTableColumnHeader column={column} title="标题" />,
      meta: { label: "标题" },
      cell: ({ row }) => (
        <button
          className="max-w-md truncate text-left font-medium text-foreground hover:text-primary hover:underline"
          onClick={() => {
            setPreviewTarget(row.original);
            setPreviewOpen(true);
          }}
          title={row.original.title}
          type="button"
        >
          {row.original.title}
        </button>
      ),
    },
    {
      accessorKey: "noticeType",
      header: "类型",
      enableSorting: false,
      cell: ({ row }) => <DictTag code={DICT_CODES.NOTICE_TYPE} value={row.original.noticeType} />,
    },
    {
      accessorKey: "status",
      header: "发布状态",
      enableSorting: false,
      cell: ({ row }) => (
        <DictBadge
          variant={row.original.status === NOTICE_STATUSES.PUBLISHED ? "success" : "secondary"}
        >
          {row.original.status === NOTICE_STATUSES.PUBLISHED ? "已发布" : "草稿"}
        </DictBadge>
      ),
    },
    {
      accessorKey: "readCount",
      header: "已读人数",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">{row.original.readCount} 人</span>
      ),
    },
    {
      accessorKey: "publishedAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title="发布时间" />,
      meta: { label: "发布时间" },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>
            {row.original.publishedAt ? formatDateTime(row.original.publishedAt) : "未发布"}
          </div>
          {row.original.createdByName ? (
            <div className="text-[11px]">创建人：{row.original.createdByName}</div>
          ) : null}
        </div>
      ),
    },
    createActionsColumn<NoticeItem>({
      header: "操作",
      maxInline: 2,
      actions: (targetRow) => {
        const notice = targetRow.original;
        const isPublished = notice.status === NOTICE_STATUSES.PUBLISHED;
        return [
          {
            id: "preview",
            label: "预览",
            onSelect: () => {
              setPreviewTarget(notice);
              setPreviewOpen(true);
            },
          },
          {
            id: "edit",
            label: "编辑",
            hidden: !canUpdateNotice,
            onSelect: () => {
              setEditingNotice(notice);
              setFormOpen(true);
            },
          },
          {
            id: "toggle-publish",
            label: isPublished ? "撤回" : "发布",
            hidden: !canPublishNotice,
            disabled: publishAction.pending,
            onSelect: () => void handleTogglePublish(notice),
          },
          { type: "separator" },
          {
            id: "delete",
            label: "删除",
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
            size="sm"
            type="button"
          >
            新增公告
          </Button>
        </Can>
      }
      description="使用富文本编辑器起草、发布与撤回内部通知和系统公告，正文以结构化 Tiptap JSON 经服务端严格 AST 白名单校验后持久化。"
      title="通知公告"
    >
      <ServerDataTable
        columns={columns}
        data={noticesQuery.data?.items}
        errorMessage="加载通知公告列表失败，请稍后重试。"
        filters={
          <>
            <DataTableDictionaryFilter
              code={DICT_CODES.NOTICE_TYPE}
              columnId="noticeType"
              title="公告类型"
            />
            <DataTableFacetedFilter
              columnId="status"
              options={[
                { label: "草稿", value: NOTICE_STATUSES.DRAFT },
                { label: "已发布", value: NOTICE_STATUSES.PUBLISHED },
              ]}
              selectionMode="single"
              showCounts={false}
              title="发布状态"
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={noticesQuery.isError}
        loading={noticesQuery.isPending}
        onRetry={() => void noticesQuery.refetch()}
        searchAriaLabel="搜索通知公告标题"
        searchPlaceholder="搜索公告标题…"
        tableState={tableState}
        total={noticesQuery.data?.total}
      />

      <NoticeFormDialog editing={editingNotice} onOpenChange={setFormOpen} open={formOpen} />

      <NoticePreviewDialog
        notice={previewTarget}
        onOpenChange={setPreviewOpen}
        open={previewOpen}
      />

      <ConfirmActionDialog
        confirmText="确认删除"
        controller={deleteConfirm}
        description={(target) =>
          `确认删除通知公告「${target.title}」吗？删除后对应的已读记录也会一并清除。`
        }
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/notices/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: "删除通知公告失败",
              successMessage: `已删除通知公告「${target.title}」`,
              invalidateKeys: INVALIDATE_SCOPES.notices,
            },
          )
        }
        title="删除通知公告"
      />
    </AdminPage>
  );
}
