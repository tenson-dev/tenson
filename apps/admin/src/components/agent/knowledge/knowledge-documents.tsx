import {
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowLeft02Icon,
  File02Icon,
  RefreshIcon,
  Search01Icon,
  Settings02Icon,
  Upload04Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { FILE_SELECTION_PERMISSIONS, KNOWLEDGE_FILES, PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableContent,
  DataTableFacetedFilter,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { FileTypeIcon } from "@tenson/ui/blocks/file-type-icon";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tenson/ui/components/collapsible";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { cn } from "@tenson/ui/lib/utils";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminFormat } from "../../../lib/i18n/format";
import { AttachmentField, useAttachmentField } from "../../attachments/attachment-field";
import { Can } from "../../auth/can";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { AdminDataTable } from "../../table/admin-data-table";
import { rowActionIcons } from "../../table/row-action-icons";
import { KnowledgeLocation } from "./knowledge-location";
import {
  KnowledgeSearchPanel,
  type KnowledgeSearchDraft,
  type KnowledgeSearchResult,
} from "./knowledge-search";

type DocumentRow = ApiComponents["schemas"]["KnowledgeDocument"];
type Base = ApiComponents["schemas"]["KnowledgeBase"];
const empty: DocumentRow[] = [];
const documentRowLabel = (doc: DocumentRow) => `${doc.name} (#${doc.id})`;

const documentStatuses = ["ready", "processing", "pending", "failed", "revoked"] as const;
const busy = (row: DocumentRow) => row.status === "processing" || row.status === "pending";
const indexPermissions = [
  PERMISSIONS.AGENT_KNOWLEDGE_UPDATE,
  ...FILE_SELECTION_PERMISSIONS,
] as const;

export function KnowledgeDocuments({
  base,
  options,
  notice,
  onEdit,
  back,
}: {
  base: Base;
  options?: ApiComponents["schemas"]["KnowledgeOptions"];
  notice: ReactNode;
  onEdit?: () => void;
  back: () => void;
}) {
  const t = useTranslations("agent.knowledge");
  const common = useTranslations("system.common");
  const { formatNumber } = useAdminFormat();
  const { id } = base;
  const canIndex = useHasPermission(indexPermissions);
  const canRemove = useHasPermission(PERMISSIONS.AGENT_KNOWLEDGE_DELETE);
  const action = useApiAction();
  const [tab, setTab] = useState<"documents" | "retrieval">("documents");
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<{ doc: DocumentRow; ordinal?: number }>();
  const [searchDraft, setSearchDraft] = useState<KnowledgeSearchDraft>();
  const [searchResult, setSearchResult] = useState<KnowledgeSearchResult>();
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
  const rows = docs.data ?? empty;
  const indexingCount = rows.filter(busy).length;
  const queryClient = useQueryClient();
  const wasBusyRef = useRef(false);
  useEffect(() => {
    const isBusy = indexingCount > 0;
    if (wasBusyRef.current && !isBusy) {
      void queryClient.invalidateQueries({ queryKey: ["get", "/api/agents/knowledge"] });
    }
    wasBusyRef.current = isBusy;
  }, [indexingCount, queryClient]);
  useEffect(
    () => () => {
      if (wasBusyRef.current) {
        void queryClient.invalidateQueries({ queryKey: ["get", "/api/agents/knowledge"] });
      }
    },
    [queryClient],
  );
  const totalChunks = rows.reduce((sum, doc) => sum + doc.chunkCount, 0);
  const ready = options?.knowledgeReady;
  const unavailable = stale || !ready;
  const rebuildDisabled = !ready || !docs.data || (!stale && rows.some(busy));

  const metadataItems: string[] = [];
  const department = options?.departments.find((item) => item.id === base.deptId);
  if (department) metadataItems.push(department.name);
  if (options?.embeddingModelName) metadataItems.push(options.embeddingModelName);
  if (docs.data) metadataItems.push(t("statsSummary", { chunks: formatNumber(totalChunks) }));

  const statusOptions = documentStatuses.map((value) => ({
    value,
    label: t(value),
  }));

  const columns: DataTableColumnDefList<DocumentRow> = [
    {
      accessorKey: "name",
      header: t("filename"),
      cell: ({ row: { original: doc } }) => {
        const previewable = !stale && doc.status === "ready";
        return (
          <div className="flex min-w-0 items-center gap-2.5">
            <FileTypeIcon fileName={doc.name} size={18} />
            {previewable ? (
              <Button
                aria-label={t("openChunks", { name: documentRowLabel(doc) })}
                variant={null}
                size={null}
                className="block min-w-0 shrink truncate rounded-none border-0 text-left font-medium text-foreground transition-colors hover:text-primary hover:underline focus-visible:underline focus-visible:[box-shadow:none]! focus-visible:outline-none active:not-aria-[haspopup]:translate-y-0"
                onClick={() => setPreview({ doc })}
              >
                {doc.name}
              </Button>
            ) : (
              <span className="truncate font-medium text-foreground">{doc.name}</span>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: "status",
      header: common("status"),
      filterFn: "inArray",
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
            {busy(doc) && (
              <span
                aria-hidden="true"
                className="mr-1.5 inline-block size-1.5 animate-pulse rounded-full bg-current"
              />
            )}
            {t(doc.status)}
          </DictBadge>
          {doc.error && (
            <span className="text-xs text-destructive">{t(`errors.${doc.error}`)}</span>
          )}
        </div>
      ),
    },
    {
      accessorKey: "chunkCount",
      header: t("chunks"),
      cell: ({ row: { original: doc } }) => (
        <span className="text-muted-foreground tabular-nums">
          {doc.status !== "ready" && doc.chunkCount === 0 ? "—" : formatNumber(doc.chunkCount)}
        </span>
      ),
    },
    createActionsColumn<DocumentRow>({
      rowLabel: ({ original }) => documentRowLabel(original),
      header: common("actions"),
      maxInline: 1,
      actions: ({ original: doc }) => [
        {
          id: "preview",
          label: t("preview"),
          hidden: stale || doc.status !== "ready",
          onSelect: () => setPreview({ doc }),
        },
        {
          id: "retry",
          label: t(doc.status === "ready" ? "reindex" : "retry"),
          hidden: !canIndex || stale || busy(doc) || doc.status === "revoked",
          disabled: !ready || action.pending,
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

  const activeTab = unavailable ? "documents" : tab;

  return (
    <div className="mx-auto w-full space-y-5 py-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t("back")}
              title={t("back")}
              className="-ml-1.5 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={back}
            >
              <HugeiconsIcon aria-hidden="true" icon={ArrowLeft02Icon} strokeWidth={2} />
            </Button>
            <h1 className="truncate text-xl font-semibold tracking-tight">{base.name}</h1>
            <DictBadge variant={stale ? "warning" : "success"}>{t(base.status)}</DictBadge>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {onEdit && (
              <Button size="sm" variant="outline" onClick={onEdit}>
                <HugeiconsIcon aria-hidden="true" icon={Settings02Icon} strokeWidth={2} />
                {t("settings")}
              </Button>
            )}
            <Can permission={indexPermissions}>
              {!stale && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={rebuildDisabled}
                  onClick={() => confirm.request("rebuild")}
                >
                  <HugeiconsIcon aria-hidden="true" icon={RefreshIcon} strokeWidth={2} />
                  {t("rebuild")}
                </Button>
              )}
              <Button size="sm" disabled={unavailable} onClick={() => setImporting(true)}>
                <HugeiconsIcon aria-hidden="true" icon={Upload04Icon} strokeWidth={2} />
                {t("importFiles")}
              </Button>
            </Can>
          </div>
        </div>

        <div className="space-y-1">
          {base.description ? (
            <p className="max-w-3xl text-xs text-muted-foreground">{base.description}</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
            {metadataItems.map((item, idx) => (
              <span key={item} className="inline-flex items-center gap-2">
                {idx > 0 && (
                  <span aria-hidden="true" className="text-border">
                    ·
                  </span>
                )}
                <span>{item}</span>
              </span>
            ))}
          </div>
        </div>
      </header>
      {notice}
      {stale && (
        <Alert className="border-amber-500/40 bg-amber-500/5">
          <HugeiconsIcon
            aria-hidden="true"
            icon={AlertCircleIcon}
            className="size-4 text-amber-600 dark:text-amber-400"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <AlertDescription>{t("rebuildBanner")}</AlertDescription>
            <Can permission={indexPermissions}>
              <Button
                size="sm"
                variant="outline"
                disabled={rebuildDisabled}
                onClick={() => confirm.request("rebuild")}
              >
                <HugeiconsIcon aria-hidden="true" icon={RefreshIcon} strokeWidth={2} />
                {t("rebuild")}
              </Button>
            </Can>
          </div>
        </Alert>
      )}

      {docs.isError && (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void docs.refetch()} />
      )}

      <Tabs value={activeTab} onValueChange={(next) => setTab(next as "documents" | "retrieval")}>
        <div className="border-b border-border/70">
          <TabsList variant="line">
            <TabsTrigger value="documents">
              <HugeiconsIcon aria-hidden="true" icon={File02Icon} strokeWidth={2} />
              <span>{t("documents")}</span>
              {docs.data && (
                <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">
                  {formatNumber(docs.data.length)}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="retrieval" disabled={unavailable}>
              <HugeiconsIcon aria-hidden="true" icon={Search01Icon} strokeWidth={2} />
              <span>{t("recall")}</span>
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="documents" className="pt-4">
          {!docs.isPending && !docs.isError && rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-muted/20 px-6 py-14 text-center">
              <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <HugeiconsIcon aria-hidden="true" icon={Upload04Icon} className="size-5" />
              </div>
              <h2 className="text-sm font-medium text-foreground">{t("emptyDocumentsTitle")}</h2>
              <p className="mt-1 max-w-md text-xs text-muted-foreground">
                {t("emptyDocumentsDescription")}
              </p>
              <Can permission={indexPermissions}>
                <Button
                  size="sm"
                  className="mt-4"
                  disabled={unavailable}
                  onClick={() => setImporting(true)}
                >
                  <HugeiconsIcon aria-hidden="true" icon={Upload04Icon} strokeWidth={2} />
                  {t("importFirst")}
                </Button>
              </Can>
            </div>
          ) : (
            <AdminDataTable
              preferenceKey="knowledge-documents"
              columns={columns}
              data={rows}
              loading={docs.isPending}
              getRowId={(d) => String(d.id)}
            >
              <DataTableToolbar>
                <div className="flex flex-1 flex-wrap items-center gap-2">
                  <DataTableSearch aria-label={t("filename")} placeholder={t("filename")} />
                  <DataTableFacetedFilter
                    columnId="status"
                    title={common("status")}
                    options={statusOptions}
                  />
                </div>
                {indexingCount > 0 && (
                  <Badge variant="secondary" className="gap-1.5 font-normal tabular-nums">
                    <span
                      aria-hidden="true"
                      className="inline-block size-1.5 animate-pulse rounded-full bg-primary"
                    />
                    {t("indexingProgress", { count: indexingCount })}
                  </Badge>
                )}
              </DataTableToolbar>
              <DataTableContent />
              <DataTablePagination />
            </AdminDataTable>
          )}
        </TabsContent>

        <TabsContent value="retrieval" className="pt-4">
          {ready && (
            <KnowledgeSearchPanel
              id={id}
              rerankModelName={options.rerankModelName}
              draft={
                searchDraft ?? {
                  query: "",
                  topK: options.defaults.retrievalTopK,
                  minScore: options.defaults.minScore,
                }
              }
              result={searchResult}
              onDraftChange={setSearchDraft}
              onResultChange={setSearchResult}
              onOpenChunk={(documentId, ordinal) => {
                const target = rows.find((doc) => doc.id === documentId);
                if (target) setPreview({ doc: target, ordinal });
              }}
            />
          )}
        </TabsContent>
      </Tabs>

      {importing && !unavailable && <ImportSheet id={id} close={() => setImporting(false)} />}
      {preview && !stale && (
        <PreviewSheet
          key={`${preview.doc.id}-${preview.ordinal ?? 0}`}
          id={id}
          doc={preview.doc}
          initialOrdinal={preview.ordinal}
          close={() => setPreview(undefined)}
        />
      )}
      {(confirm.target !== "rebuild" || ready) && (
        <ConfirmActionDialog
          controller={confirm}
          title={(target) => t(target === "rebuild" ? "rebuild" : "deleteDocument")}
          description={(target) =>
            target === "rebuild"
              ? t("rebuildHint", { name: base.name })
              : t("deleteFile", { name: target.name })
          }
          confirmText={(target) =>
            target === "rebuild" ? t("confirmRebuild") : common("deleteConfirm")
          }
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
      )}
    </div>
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

function PreviewSheet({
  id,
  doc,
  initialOrdinal,
  close,
}: {
  id: number;
  doc: DocumentRow;
  initialOrdinal?: number;
  close: () => void;
}) {
  const t = useTranslations("agent.knowledge");
  const { formatNumber } = useAdminFormat();
  const pageSize = 10;
  const [page, setPage] = useState(() =>
    initialOrdinal ? Math.max(1, Math.ceil(initialOrdinal / pageSize)) : 1,
  );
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
          <SheetTitle className="flex items-center gap-2">
            <FileTypeIcon fileName={doc.name} size={18} />
            <span className="truncate">{doc.name}</span>
          </SheetTitle>
        </SheetHeader>
        <SheetBody aria-busy={result.isPending}>
          {result.isError ? (
            <QueryErrorAlert message={t("loadFailed")} onRetry={() => void result.refetch()} />
          ) : result.isPending ? (
            <div className="space-y-4 py-2">
              {[1, 2, 3].map((item) => (
                <div key={item} className="space-y-2 border-b pb-4">
                  <Skeleton className="h-3.5 w-36" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-5/6" />
                </div>
              ))}
            </div>
          ) : result.data.items.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">{t("noChunks")}</p>
          ) : (
            <div className="divide-y">
              {result.data.items.map((item) => {
                const { ordinal, content, section } = item;
                const highlighted = initialOrdinal === ordinal;
                return (
                  <article
                    key={ordinal}
                    className={cn(
                      "space-y-2 py-4",
                      highlighted && "my-2 rounded-lg border border-primary/40 bg-primary/5 px-3",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <h3 className="min-w-0 font-medium wrap-anywhere">
                        <KnowledgeLocation {...item} />
                      </h3>
                      <span className="tabular-nums">
                        {t("charCount", { count: formatNumber(content.length) })}
                      </span>
                    </div>
                    <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
                      {content}
                    </p>
                    {section && section.content !== content && (
                      <Collapsible>
                        <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                          {t("sectionContext")}
                          <HugeiconsIcon
                            aria-hidden
                            icon={ArrowDown01Icon}
                            className="size-3.5 transition-transform group-aria-expanded:rotate-180"
                          />
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <p className="mt-2 rounded-lg bg-muted/50 p-3 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
                            {section.content}
                          </p>
                        </CollapsibleContent>
                      </Collapsible>
                    )}
                  </article>
                );
              })}
            </div>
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
