import type { ApiComponents } from "@tenson/api-client";
import { FILE_SELECTION_PERMISSIONS, KNOWLEDGE_FILES, PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableContent,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useHasPermission } from "../../lib/authz";
import { useConfirmAction } from "../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { AdminDataTable } from "../admin-data-table";
import { AttachmentField, useAttachmentField } from "../attachment-field";
import { Can } from "../can";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import { rowActionIcons } from "../row-action-icons";
import { AdminPage } from "../server-data-table";
import { KnowledgeLocation } from "./knowledge-location";
import { KnowledgeSearch } from "./knowledge-search";

type DocumentRow = ApiComponents["schemas"]["KnowledgeDocument"];
type Base = ApiComponents["schemas"]["KnowledgeBase"];
const empty: DocumentRow[] = [];
const busy = (row: DocumentRow) => row.status === "processing" || row.status === "pending";
const indexPermissions = [
  PERMISSIONS.AGENT_KNOWLEDGE_UPDATE,
  ...FILE_SELECTION_PERMISSIONS,
] as const;

export function KnowledgeDocuments({ base, back }: { base: Base; back: () => void }) {
  const t = useTranslations("agent.knowledge");
  const common = useTranslations("system.common");
  const { id } = base;
  const canIndex = useHasPermission(indexPermissions);
  const canRemove = useHasPermission(PERMISSIONS.AGENT_KNOWLEDGE_DELETE);
  const action = useApiAction();
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<DocumentRow>();
  const confirm = useConfirmAction<DocumentRow | "rebuild">();
  const stale = base.status === "needs_reindex";
  const docs = $api.useQuery(
    "get",
    "/api/agents/knowledge/{id}/documents",
    { params: { path: { id } } },
    { refetchInterval: (query) => (query.state.data?.some(busy) ? 1500 : false) },
  );
  const messages = {
    fallbackError: t("failedAction"),
    invalidateKeys: INVALIDATE_SCOPES.knowledge,
  };
  const columns: DataTableColumnDefList<DocumentRow> = [
    { accessorKey: "name", header: t("filename") },
    {
      accessorKey: "status",
      header: common("status"),
      cell: ({ row: { original: doc } }) => (
        <div className="grid justify-items-start gap-1">
          <DictBadge
            variant={
              doc.status === "ready"
                ? "success"
                : doc.status === "failed"
                  ? "destructive"
                  : "secondary"
            }
          >
            {t(doc.status)}
          </DictBadge>
          {doc.error && (
            <span className="text-xs text-destructive">{t(`errors.${doc.error}`)}</span>
          )}
        </div>
      ),
    },
    { accessorKey: "chunkCount", header: t("chunks") },
    createActionsColumn<DocumentRow>({
      header: common("actions"),
      maxInline: 1,
      actions: ({ original: doc }) => [
        {
          id: "preview",
          label: t("preview"),
          hidden: stale || doc.status !== "ready",
          onSelect: () => setPreview(doc),
        },
        {
          id: "retry",
          label: t(doc.status === "ready" ? "reindex" : "retry"),
          hidden: !canIndex || stale || busy(doc) || doc.status === "revoked",
          disabled: action.pending,
          onSelect: () =>
            void action.run(
              (api) =>
                api.POST("/api/agents/knowledge/{id}/documents/{documentId}/retry", {
                  params: { path: { id, documentId: doc.id } },
                }),
              messages,
            ),
        },
        {
          id: "delete",
          menuIcon: rowActionIcons.delete,
          label: common("delete"),
          destructive: true,
          hidden: !canRemove,
          onSelect: () => confirm.request(doc),
        },
      ],
    }),
  ];
  return (
    <AdminPage
      title={
        <span className="flex items-center gap-2">
          {base.name}
          {stale && <DictBadge variant="warning">{t("needs_reindex")}</DictBadge>}
        </span>
      }
      actions={
        <>
          <Button size="sm" variant="ghost" onClick={back}>
            {t("back")}
          </Button>
          <Button size="sm" variant="outline" disabled={stale} onClick={() => setSearching(true)}>
            {t("recall")}
          </Button>
          <Can permission={indexPermissions}>
            <Button
              size="sm"
              variant="outline"
              disabled={!docs.data || (!stale && docs.data.some(busy))}
              onClick={() => confirm.request("rebuild")}
            >
              {t("rebuild")}
            </Button>
            <Button size="sm" disabled={stale} onClick={() => setImporting(true)}>
              {t("importFiles")}
            </Button>
          </Can>
        </>
      }
    >
      {docs.isError && (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void docs.refetch()} />
      )}
      <AdminDataTable
        preferenceKey="knowledge-documents"
        columns={columns}
        data={docs.data ?? empty}
        loading={docs.isPending}
        getRowId={(d) => String(d.id)}
      >
        <DataTableToolbar>
          <DataTableSearch aria-label={t("filename")} placeholder={t("filename")} />
        </DataTableToolbar>
        <DataTableContent />
        <DataTablePagination />
      </AdminDataTable>
      {searching && !stale && <KnowledgeSearch id={id} close={() => setSearching(false)} />}
      {importing && <ImportSheet id={id} close={() => setImporting(false)} />}
      {preview && !stale && (
        <PreviewSheet id={id} doc={preview} close={() => setPreview(undefined)} />
      )}
      <ConfirmActionDialog
        controller={confirm}
        title={(target) => t(target === "rebuild" ? "rebuild" : "deleteDocument")}
        description={(target) =>
          target === "rebuild"
            ? t("rebuildHint", { name: base.name })
            : t("deleteFile", { name: target.name })
        }
        confirmText={(target) => (target === "rebuild" ? t("rebuild") : common("deleteConfirm"))}
        onConfirm={(target, run) =>
          target === "rebuild"
            ? run(
                (api) =>
                  api.POST("/api/agents/knowledge/{id}/rebuild", { params: { path: { id } } }),
                messages,
              )
            : run(
                (api) =>
                  api.DELETE("/api/agents/knowledge/{id}/documents/{documentId}", {
                    params: { path: { id, documentId: target.id } },
                  }),
                messages,
              )
        }
      />
    </AdminPage>
  );
}

function ImportSheet({ id, close }: { id: number; close: () => void }) {
  const t = useTranslations("agent.knowledge");
  const field = useAttachmentField({ ...KNOWLEDGE_FILES, uploadSource: "standalone" });
  const action = useApiAction();
  const [uploading, setUploading] = useState(false);
  const pending = uploading || action.pending;
  async function submit() {
    setUploading(true);
    try {
      const fileIds = await field.prepare();
      if (fileIds?.length)
        await action.run(
          (api) =>
            api.POST("/api/agents/knowledge/{id}/documents", {
              params: { path: { id } },
              body: { fileIds },
            }),
          {
            fallbackError: t("failedAction"),
            invalidateKeys: INVALIDATE_SCOPES.knowledge,
            onSuccess: close,
          },
        );
    } finally {
      setUploading(false);
    }
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("importFiles")}</SheetTitle>
          <SheetDescription>{t("importHint")}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <AttachmentField
            field={field}
            disabled={pending}
            queryCandidates={(query) =>
              $api.queryOptions("get", "/api/agents/knowledge/{id}/candidates", {
                params: { path: { id }, query },
              })
            }
          />
        </SheetBody>
        <SheetFooter>
          <Button disabled={pending || !field.count} onClick={() => void submit()}>
            {t("importFiles")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function PreviewSheet({ id, doc, close }: { id: number; doc: DocumentRow; close: () => void }) {
  const t = useTranslations("agent.knowledge");
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const result = $api.useQuery(
    "get",
    "/api/agents/knowledge/{id}/documents/{documentId}/chunks",
    { params: { path: { id, documentId: doc.id }, query: { page, pageSize } } },
    { gcTime: 0, retry: false },
  );
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{doc.name}</SheetTitle>
        </SheetHeader>
        <SheetBody aria-busy={result.isPending}>
          {result.isError ? (
            <QueryErrorAlert message={t("loadFailed")} onRetry={() => void result.refetch()} />
          ) : (
            result.data?.items.map(({ ordinal, content, location: l }) => (
              <article key={ordinal} className="space-y-2 border-b py-4">
                <h3 className="text-xs font-medium text-muted-foreground">
                  <KnowledgeLocation ordinal={ordinal} location={l} />
                </h3>
                <p className="text-sm wrap-anywhere whitespace-pre-wrap">{content}</p>
              </article>
            ))
          )}
        </SheetBody>
        <SheetFooter className="flex-row items-center">
          <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
            {t("prev")}
          </Button>
          <span className="text-sm tabular-nums">
            {page} / {Math.max(1, Math.ceil((result.data?.total ?? doc.chunkCount) / pageSize))}
          </span>
          <Button
            variant="outline"
            disabled={!result.data || page * pageSize >= result.data.total}
            onClick={() => setPage(page + 1)}
          >
            {t("next")}
          </Button>
          <Button variant="ghost" onClick={close}>
            {t("close")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
