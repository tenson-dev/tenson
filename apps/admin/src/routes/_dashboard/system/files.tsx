import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  FILE_ASSOCIATION_STATUS_VALUES,
  MANAGED_FILE_BIZ_TYPE_VALUES,
  PERMISSIONS,
} from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  DataTableFacetedFilter,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { FileTypeIcon } from "@tenson/ui/blocks/file-type-icon";
import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import {
  PreviewName,
  storedPreview,
  useFilePreview,
} from "../../../components/attachments/file-preview";
import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import {
  FileAssociationBadge,
  FileDetailSheet,
} from "../../../components/system/file-detail-sheet";
import { FileUploadAction } from "../../../components/system/file-upload-action";
import { rowActionIcons } from "../../../components/table/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api/client";
import { requestFileDownload, useControlledDownload } from "../../../lib/api/file-transfer";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useAttachmentQueryOptions } from "../../../lib/attachments/query";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { useAdminFormat } from "../../../lib/i18n/format";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table/table-search";

type FileRow = ApiComponents["schemas"]["FileListItem"] & { downloadPending: boolean };

const fileRowLabel = (file: FileRow) => `${file.originalName} (#${file.id})`;

const filesTableSearch = defineTableSearch({
  defaultPageSize: 10,
  sortBy: ["createdAt"],
  columnFilters: ["bizType", "fileType", "associationStatus"],
  filters: {
    keyword: stringFilter,
    bizType: enumFilter(MANAGED_FILE_BIZ_TYPE_VALUES),
    fileType: enumFilter(ALLOWED_UPLOAD_EXTENSIONS),
    associationStatus: enumFilter(FILE_ASSOCIATION_STATUS_VALUES),
    startAt: isoDateFilter,
    endBefore: isoDateFilter,
  },
});

const fileTypes = ALLOWED_UPLOAD_EXTENSIONS.map((value) => ({
  value,
  label: value.slice(1).toUpperCase(),
}));

export const Route = createFileRoute("/_dashboard/system/files")({
  validateSearch: (raw) => filesTableSearch.validateSearch({ ...raw, sortBy: "createdAt" }),
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_FILE_LIST),
  component: FilesPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "permissions.system:file:list") }],
  }),
});

function FilesPage() {
  const t = useTranslations("files");
  const [fileId, setFileId] = useState<number>();
  const permissions = useTranslations("permissions");
  const transfer = useTranslations("transfer");
  const common = useTranslations("system.common");
  const canDownload = useHasPermission(PERMISSIONS.SYSTEM_FILE_DOWNLOAD);
  const canDelete = useHasPermission([
    PERMISSIONS.SYSTEM_FILE_LIST,
    PERMISSIONS.SYSTEM_FILE_DELETE,
  ]);
  const deleteConfirm = useConfirmAction<FileRow>();
  const requestDelete = deleteConfirm.request;
  const { download, pending } = useControlledDownload();
  const formatDateTime = useAdminDateTime();
  const { formatBytes } = useAdminFormat();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, query, tableState, updateSearch } = filesTableSearch.createControls(
    Route.useSearch(),
    (update, replace) => {
      void navigate({ search: update, replace });
    },
  );
  const files = $api.useQuery(
    "get",
    "/api/files",
    { params: { query } },
    useAttachmentQueryOptions(),
  );
  // 重新授权期间及失败后，旧文件和分页总数都不能透露原记录的存在。
  const loading = files.isPending || files.fetchStatus !== "idle";
  const page = !loading && files.isSuccess ? files.data : undefined;
  const downloadFile = useCallback(
    (id: number) => download(id, () => requestFileDownload(id)),
    [download],
  );
  // 下载状态随行数据更新，保持操作列和原按钮稳定，Sheet 关闭时才能还原焦点。
  const rows = useMemo(
    () => page?.items.map((file) => ({ ...file, downloadPending: pending })),
    [page?.items, pending],
  );
  const preview = useFilePreview(
    page?.items.map((file) => (file.canDownload ? storedPreview(file) : undefined)) ?? [],
  );
  const actions = useMemo(
    () =>
      createActionsColumn<FileRow>({
        rowLabel: ({ original }) => fileRowLabel(original),
        maxInline: 2,
        size: 124,
        actions: [
          {
            id: "details",
            label: t("details"),
            onSelect: ({ original }) => setFileId(original.id),
          },
          {
            id: "download",
            label: transfer("download"),
            hidden: ({ original }) => !canDownload || !original.canDownload,
            disabled: ({ original }) => original.downloadPending,
            onSelect: ({ original }) => downloadFile(original.id),
          },
          {
            id: "delete",
            label: common("delete"),
            menuIcon: rowActionIcons.delete,
            inline: false,
            destructive: true,
            hidden: ({ original }) => !canDelete || !original.canDelete,
            onSelect: ({ original }) => requestDelete(original),
          },
        ],
      }),
    [canDelete, canDownload, common, downloadFile, requestDelete, t, transfer],
  );
  if (files.error?.code === "FORBIDDEN") return <Navigate to="/403" replace />;

  const columns: DataTableColumnDefList<FileRow> = [
    {
      id: "fileType",
      accessorKey: "originalName",
      header: t("name"),
      enableSorting: false,
      size: 176,
      cell: ({ row: { original: file } }) => (
        <div className="flex items-center gap-3">
          <FileTypeIcon fileName={file.originalName} size={32} />
          <div className="min-w-0">
            {preview.canPreview(file.id) ? (
              <PreviewName
                name={file.originalName}
                rowLabel={fileRowLabel(file)}
                onClick={() => preview.open(file.id)}
              />
            ) : (
              <div className="truncate font-medium" title={file.originalName}>
                {file.originalName}
              </div>
            )}
            <div className="text-xs text-muted-foreground">{formatBytes(file.sizeBytes)}</div>
          </div>
        </div>
      ),
    },
    {
      accessorKey: "bizType",
      header: t("source"),
      enableSorting: false,
      size: 132,
      meta: { cellClassName: "whitespace-normal text-balance" },
      cell: ({ row }) => t(`sources.${row.original.bizType}`),
    },
    {
      accessorKey: "reference",
      header: t("reference"),
      enableSorting: false,
      size: 108,
      cell: ({ row }) => {
        const { reference } = row.original;
        if (!reference) return "—";
        return (
          <div>
            <div className="truncate" title={reference.entityName}>
              {reference.entityName}
            </div>
            <div className="truncate text-xs text-muted-foreground" title={reference.recordNo}>
              {reference.recordNo}
            </div>
          </div>
        );
      },
    },
    {
      accessorKey: "associationStatus",
      header: t("associationStatus"),
      enableSorting: false,
      size: 140,
      cell: ({ row }) => <FileAssociationBadge status={row.original.associationStatus} />,
    },
    {
      accessorKey: "uploaderName",
      header: t("uploader"),
      enableSorting: false,
      size: 96,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate" title={row.original.uploaderName}>
            {row.original.uploaderName}
          </span>
          {row.original.uploaderArchived ? (
            <DictBadge variant="secondary">{t("archivedUploader")}</DictBadge>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("uploadedAt")} />,
      meta: { label: t("uploadedAt") },
      sortDescFirst: true,
      size: 144,
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.createdAt, t("uploadDatePattern"))}
        </span>
      ),
    },
    actions,
  ];

  return (
    <AdminPage
      actions={<FileUploadAction />}
      description={t("description")}
      title={permissions(PERMISSIONS.SYSTEM_FILE_LIST)}
    >
      <ServerDataTable
        columns={columns}
        data={rows}
        errorMessage={t("loadFailed")}
        filters={
          <>
            <DataTableFacetedFilter
              columnId="bizType"
              options={MANAGED_FILE_BIZ_TYPE_VALUES.map((value) => ({
                value,
                label: t(`sources.${value}`),
              }))}
              selectionMode="single"
              showCounts={false}
              title={t("source")}
            />
            <DataTableFacetedFilter
              columnId="fileType"
              options={fileTypes}
              selectionMode="single"
              showCounts={false}
              title={t("fileType")}
            />
            <DataTableFacetedFilter
              columnId="associationStatus"
              options={FILE_ASSOCIATION_STATUS_VALUES.map((value) => ({
                value,
                label: t(`states.${value}`),
              }))}
              selectionMode="single"
              showCounts={false}
              title={t("associationStatus")}
            />
            <LogDateRangeFilter
              endBefore={search.endBefore}
              onChange={(patch) => updateSearch({ page: 1, ...patch })}
              startAt={search.startAt}
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={files.isError}
        loading={loading}
        onRetry={() => void files.refetch()}
        searchAriaLabel={t("search")}
        searchPlaceholder={t("searchPlaceholder")}
        tableState={tableState}
        total={page?.total}
      />
      {preview.dialog}
      <FileDetailSheet
        fileId={fileId}
        onClose={() => setFileId(undefined)}
        onDownload={downloadFile}
        downloadPending={pending}
      />
      <div className="contents wrap-anywhere">
        <ConfirmActionDialog
          controller={deleteConfirm}
          title={t("deleteFile")}
          description={(file) => t("deleteDescription", { name: file.originalName })}
          confirmText={common("deleteConfirm")}
          onConfirm={({ id }, run) =>
            run((api) => api.DELETE("/api/files/{id}", { params: { path: { id } } }), {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted"),
              invalidateKeys: INVALIDATE_SCOPES.files,
            })
          }
        />
      </div>
    </AdminPage>
  );
}
