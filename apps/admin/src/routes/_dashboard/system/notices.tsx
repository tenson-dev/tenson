import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { DICT_CODES, NOTICE_STATUSES, PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import {
  DataTable,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableFacetedFilter,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/components/data-table";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { useEffect, useRef, useState } from "react";

import { Can } from "../../../components/can";
import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import {
  NOTICE_INVALIDATE_KEYS,
  NoticeFormDialog,
  type NoticeItem,
  NoticePreviewDialog,
} from "../../../components/system/notice-modals";
import { $api, apiFetchClient } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { evaluatePermissionGuard } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import {
  createUrlTableControls,
  parseTableSearchParams,
  type SerializedTableSearchParams,
  serializeTableSearchParams,
} from "../../../lib/table-search";

const EMPTY_NOTICES: NoticeItem[] = [];

export const Route = createFileRoute("/_dashboard/system/notices")({
  validateSearch: (search: Record<string, unknown>): SerializedTableSearchParams =>
    serializeTableSearchParams(parseTableSearchParams(search)),
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.SYSTEM_NOTICE_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: NoticesPage,
});

function NoticesPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, tableState } = createUrlTableControls(rawSearch, (update) => {
    void navigate({ search: update });
  });

  const sortByParam =
    search.sortBy === "title" ||
    search.sortBy === "publishedAt" ||
    search.sortBy === "createdAt" ||
    search.sortBy === "updatedAt" ||
    search.sortBy === "id"
      ? search.sortBy
      : undefined;

  const noticesQuery = $api.useQuery("get", "/api/notices", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.noticeType ? { noticeType: search.noticeType } : {}),
        ...(search.status === "draft" || search.status === "published"
          ? { status: search.status }
          : {}),
        ...(sortByParam ? { sortBy: sortByParam, sortOrder: search.sortOrder } : {}),
      },
    },
  });

  const notices = noticesQuery.data?.items ?? EMPTY_NOTICES;

  const [formOpen, setFormOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState<NoticeItem | null>(null);
  const [previewTarget, setPreviewTarget] = useState<NoticeItem | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<NoticeItem | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const deleteAction = useApiAction();
  const publishAction = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const ok = await deleteAction.run(
      () =>
        apiFetchClient.DELETE("/api/notices/{id}", {
          params: { path: { id: deleteTarget.id } },
        }),
      {
        fallbackError: "删除通知公告失败",
        successMessage: `已删除通知公告「${deleteTarget.title}」`,
        invalidateKeys: NOTICE_INVALIDATE_KEYS,
      },
    );
    if (ok && mountedRef.current) {
      setDeleteOpen(false);
    }
  };

  const handleTogglePublish = async (notice: NoticeItem) => {
    if (notice.status === NOTICE_STATUSES.PUBLISHED) {
      await publishAction.run(
        () =>
          apiFetchClient.POST("/api/notices/{id}/revoke", {
            params: { path: { id: notice.id } },
          }),
        {
          fallbackError: "撤回通知公告失败",
          successMessage: `已将「${notice.title}」撤回为草稿`,
          invalidateKeys: NOTICE_INVALIDATE_KEYS,
        },
      );
      return;
    }

    await publishAction.run(
      () =>
        apiFetchClient.POST("/api/notices/{id}/publish", {
          params: { path: { id: notice.id } },
        }),
      {
        fallbackError: "发布通知公告失败",
        successMessage: `已发布「${notice.title}」，所有登录用户可见`,
        invalidateKeys: NOTICE_INVALIDATE_KEYS,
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
    {
      id: "actions",
      header: "操作",
      enableHiding: false,
      enableSorting: false,
      cell: ({ row }) => {
        const notice = row.original;
        const isPublished = notice.status === NOTICE_STATUSES.PUBLISHED;
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              onClick={() => {
                setPreviewTarget(notice);
                setPreviewOpen(true);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              预览
            </Button>
            <Can permission={PERMISSIONS.SYSTEM_NOTICE_UPDATE}>
              <Button
                onClick={() => {
                  setEditingNotice(notice);
                  setFormOpen(true);
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                编辑
              </Button>
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_NOTICE_PUBLISH}>
              <Button
                disabled={publishAction.pending}
                onClick={() => void handleTogglePublish(notice)}
                size="xs"
                type="button"
                variant={isPublished ? "outline" : "secondary"}
              >
                {isPublished ? "撤回" : "发布"}
              </Button>
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_NOTICE_DELETE}>
              <Button
                onClick={() => {
                  setDeleteTarget(notice);
                  setDeleteOpen(true);
                }}
                size="xs"
                type="button"
                variant="destructive"
              >
                删除
              </Button>
            </Can>
          </div>
        );
      },
    },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">通知公告</h1>
          <p className="text-xs text-muted-foreground">
            使用富文本编辑器起草、发布与撤回内部通知和系统公告，正文以结构化 Tiptap JSON
            经服务端严格 AST 白名单校验后持久化。
          </p>
        </div>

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
      </div>

      {noticesQuery.isError ? (
        <div
          className="flex items-center justify-between rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
          role="alert"
        >
          <span>加载通知公告列表失败，请稍后重试。</span>
          <Button
            onClick={() => void noticesQuery.refetch()}
            size="xs"
            type="button"
            variant="outline"
          >
            重试
          </Button>
        </div>
      ) : null}

      <DataTable
        columns={columns}
        data={notices}
        enableMultiSort={false}
        enablePagination
        getRowId={(row) => String(row.id)}
        loading={noticesQuery.isPending}
        manualFiltering
        manualPagination
        manualSorting
        rowCount={noticesQuery.data?.total ?? 0}
        {...tableState}
      >
        <DataTableToolbar>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <DataTableSearch aria-label="搜索通知公告标题" placeholder="搜索公告标题…" />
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
          </div>
          <DataTableViewOptions />
        </DataTableToolbar>
        <DataTableContent />
        <DataTablePagination />
      </DataTable>

      <NoticeFormDialog
        editing={editingNotice}
        key={formOpen ? `notice-${editingNotice?.id ?? "create"}` : "notice-closed"}
        onOpenChange={setFormOpen}
        open={formOpen}
      />

      <NoticePreviewDialog
        notice={previewTarget}
        onOpenChange={setPreviewOpen}
        open={previewOpen}
      />

      <ConfirmDialog
        confirmText="确认删除"
        description={
          deleteTarget
            ? `确认删除通知公告「${deleteTarget.title}」吗？删除后对应的已读记录也会一并清除。`
            : undefined
        }
        loading={deleteAction.pending}
        onConfirm={handleConfirmDelete}
        onOpenChange={setDeleteOpen}
        open={deleteOpen}
        title="删除通知公告"
        variant="destructive"
      />
    </div>
  );
}
