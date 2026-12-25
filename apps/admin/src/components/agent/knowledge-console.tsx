import { useSelector } from "@tanstack/react-form";
import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import {
  knowledgeChunkStrategies,
  knowledgeIndexFields,
  PERMISSIONS,
  validationMessage,
} from "@tenson/shared";
import {
  createActionsColumn,
  DataTableContent,
  DataTableSearch,
  DataTableToolbar,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../lib/api";
import { useHasPermission } from "../../lib/authz";
import { useConfirmAction } from "../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { AdminDataTable } from "../admin-data-table";
import { useAdminForm, useDialogFormAction } from "../admin-form";
import { Can } from "../can";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import { rowActionIcons } from "../row-action-icons";
import { AdminPage } from "../server-data-table";
import { KnowledgeDocuments } from "./knowledge-documents";

type Base = ApiComponents["schemas"]["KnowledgeBase"];
type Options = ApiComponents["schemas"]["KnowledgeOptions"];
const empty: Base[] = [];
const indexDefaults = z.object(knowledgeIndexFields).parse({});

export function KnowledgeConsole({
  impersonated,
  recordNo,
  onOpen,
}: {
  impersonated: boolean;
  recordNo?: string;
  onOpen: (next?: string) => void;
}) {
  const t = useTranslations("agent.knowledge");
  const labels = useTranslations("agent.definitions");
  const common = useTranslations("system.common");
  const update = useHasPermission(PERMISSIONS.AGENT_KNOWLEDGE_UPDATE);
  const remove = useHasPermission(PERMISSIONS.AGENT_KNOWLEDGE_DELETE);
  const [editing, setEditing] = useState<Base | "create" | null>(null);
  const list = $api.useQuery("get", "/api/agents/knowledge", {}, { enabled: !impersonated });
  const options = $api.useQuery(
    "get",
    "/api/agents/knowledge/options",
    {},
    { enabled: !impersonated },
  );
  const confirm = useConfirmAction<Base>();
  if (impersonated) return <AdminPage title={t("title")}>{labels("blocked")}</AdminPage>;
  const active = list.data?.find((row) => String(row.id) === recordNo);
  if (active) {
    const meta = {
      departmentName: options.data?.departments.find((d) => d.id === active.deptId)?.name,
      embeddingModelName: options.data?.models.find((m) => m.id === active.embeddingModelId)?.name,
      rerankModelName: active.rerankModelId
        ? options.data?.models.find((m) => m.id === active.rerankModelId)?.name
        : undefined,
    };
    return (
      <>
        <KnowledgeDocuments
          base={active}
          meta={meta}
          onEdit={update && options.data ? () => setEditing(active) : undefined}
          back={() => onOpen()}
        />
        {editing && options.data && (
          <KnowledgeSheet
            editing={editing === "create" ? null : editing}
            options={options.data}
            close={() => setEditing(null)}
          />
        )}
      </>
    );
  }
  const columns: DataTableColumnDefList<Base> = [
    {
      id: "name",
      accessorFn: (row) => row.name + " " + row.description,
      header: t("name"),
      cell: ({ row: { original: item } }) => (
        <div className="grid gap-0.5">
          <span className="font-medium">{item.name}</span>
          {item.description && (
            <span className="max-w-64 truncate text-xs text-muted-foreground">
              {item.description}
            </span>
          )}
        </div>
      ),
    },
    {
      id: "department",
      header: t("dept"),
      accessorFn: (row) => options.data?.departments.find((d) => d.id === row.deptId)?.name,
    },
    {
      id: "embedding",
      header: t("embedding"),
      accessorFn: (row) => options.data?.models.find((m) => m.id === row.embeddingModelId)?.name,
    },
    {
      id: "roles",
      header: labels("roles"),
      accessorFn: (row) =>
        row.allowedRoleIds.length
          ? labels("roleCount", { count: row.allowedRoleIds.length })
          : labels("all"),
    },
    {
      accessorKey: "status",
      header: common("status"),
      cell: ({ row }) => (
        <DictBadge variant={row.original.status === "ready" ? "success" : "warning"}>
          {t(row.original.status)}
        </DictBadge>
      ),
    },
    createActionsColumn<Base>({
      header: common("actions"),
      maxInline: 2,
      actions: () => [
        {
          id: "documents",
          label: t("documents"),
          onSelect: (row) => onOpen(String(row.original.id)),
        },
        {
          id: "edit",
          label: common("edit"),
          hidden: !update || !options.data,
          onSelect: (row) => setEditing(row.original),
        },
        {
          id: "delete",
          menuIcon: rowActionIcons.delete,
          label: common("delete"),
          destructive: true,
          hidden: !remove,
          onSelect: (row) => confirm.request(row.original),
        },
      ],
    }),
  ];
  return (
    <AdminPage
      title={t("title")}
      actions={
        <Can permission={PERMISSIONS.AGENT_KNOWLEDGE_CREATE}>
          <Button size="sm" disabled={!options.data} onClick={() => setEditing("create")}>
            {t("create")}
          </Button>
        </Can>
      }
    >
      {(list.isError || options.isError) && (
        <QueryErrorAlert
          message={t("loadFailed")}
          onRetry={() => void Promise.all([list.refetch(), options.refetch()])}
        />
      )}
      <AdminDataTable
        data={list.data ?? empty}
        columns={columns}
        loading={list.isPending}
        getRowId={(row) => String(row.id)}
        preferenceKey="knowledge-bases"
        enablePagination={false}
      >
        <DataTableToolbar>
          <DataTableSearch aria-label={t("search")} placeholder={t("search")} />
        </DataTableToolbar>
        <DataTableContent />
      </AdminDataTable>
      {editing && options.data && (
        <KnowledgeSheet
          editing={editing === "create" ? null : editing}
          options={options.data}
          close={() => setEditing(null)}
        />
      )}
      <ConfirmActionDialog
        controller={confirm}
        title={t("deleteTitle")}
        description={(item) => t("deleteBase", { name: item.name })}
        confirmText={common("deleteConfirm")}
        onConfirm={(item, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/knowledge/{id}", { params: { path: { id: item.id } } }),
            { fallbackError: t("failedAction"), invalidateKeys: INVALIDATE_SCOPES.knowledge },
          )
        }
      />
    </AdminPage>
  );
}

function KnowledgeSheet({
  editing,
  options,
  close,
}: {
  editing: Base | null;
  options: Options;
  close: () => void;
}) {
  const t = useTranslations("agent.knowledge");
  const labels = useTranslations("agent.definitions");
  const common = useTranslations("system.common");
  const canListModels = useHasPermission(PERMISSIONS.AGENT_MODEL_LIST);
  const action = useDialogFormAction(close);
  const {
    id,
    status: _,
    ...defaults
  } = editing ?? {
    id: 0,
    status: "ready",
    name: "",
    description: "",
    deptId: 0,
    allowedRoleIds: [],
    embeddingModelId: "",
    rerankModelId: null,
    chunkSize: 512,
    chunkOverlap: 64,
    retrievalTopK: 5,
    minScore: null,
    rerankMinScore: 0.05,
    ...indexDefaults,
  };
  const form = useAdminForm({
    defaultValues: defaults,
    onSubmit: async ({ value }) => {
      // 固定长度切片不使用章节上限，提交时保留原设置，避免写入已隐藏的未完成输入。
      const body =
        value.chunkStrategy === "fixed"
          ? { ...value, parentMaxChars: defaults.parentMaxChars }
          : value;
      const config = {
        fallbackError: t("failedAction"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.knowledge,
      };
      if (editing)
        await action.run(
          (api) => api.PUT("/api/agents/knowledge/{id}", { params: { path: { id } }, body }),
          config,
        );
      else await action.run((api) => api.POST("/api/agents/knowledge", { body }), config);
    },
  });
  const chunkSize = useSelector(form.store, (state) => state.values.chunkSize);
  const chunkStrategy = useSelector(form.store, (state) => state.values.chunkStrategy);
  const models = (type: string) =>
    options.models.filter((m) => m.type === type).map((m) => ({ value: m.id, label: m.name }));
  const embeddingModels = models("embedding");
  const rerankModels = models("rerank");
  const maxOverlap = Math.max(0, Math.floor((Number.isFinite(chunkSize) ? chunkSize : 512) / 2));
  return (
    <form.AppForm>
      <form.Sheet
        title={t(editing ? "edit" : "create")}
        onClose={close}
        submitLabel={common("save")}
        submitDisabled={embeddingModels.length === 0}
      >
        <div className="space-y-4">
          <h3 className="text-sm font-medium">{t("sectionBasic")}</h3>
          <form.AppField
            name="name"
            validators={{
              onChange: z.string().trim().min(1, validationMessage("validation.nameRequired")),
            }}
          >
            {(f) => (
              <f.Text
                label={t("name")}
                placeholder={t("namePlaceholder")}
                required
                maxLength={128}
              />
            )}
          </form.AppField>
          <form.AppField name="description">
            {(f) => (
              <f.Textarea
                label={labels("description")}
                placeholder={t("descriptionPlaceholder")}
                rows={2}
                maxLength={1024}
              />
            )}
          </form.AppField>
          <form.AppField
            name="deptId"
            validators={{
              onChange: z.int().positive(validationMessage("validation.departmentRequired")),
            }}
          >
            {(f) => (
              <f.Select
                label={t("dept")}
                placeholder={t("deptPlaceholder")}
                required
                disabled={options.departments.length === 0}
                value={f.state.value ? String(f.state.value) : null}
                items={options.departments.map((d) => ({ value: String(d.id), label: d.name }))}
                onValueChange={(v) => f.handleChange(Number(v))}
              />
            )}
          </form.AppField>
          {options.roles.length > 0 ? (
            <form.AppField name="allowedRoleIds">
              {(f) => (
                <f.CheckboxGroup
                  label={labels("roles")}
                  description={t("roleHint")}
                  items={options.roles.map((r) => ({ value: r.id, label: r.name }))}
                />
              )}
            </form.AppField>
          ) : (
            <div className="space-y-1">
              <span className="text-sm font-medium">{labels("roles")}</span>
              <p className="text-xs text-muted-foreground">{t("roleHint")}</p>
            </div>
          )}
        </div>

        <div className="space-y-4 border-t border-border/60 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{t("sectionModels")}</h3>
            {canListModels && embeddingModels.length === 0 && (
              <Link to="/agent/models" className="text-xs font-medium text-primary hover:underline">
                {t("configureModels")}
              </Link>
            )}
          </div>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <form.AppField
              name="embeddingModelId"
              validators={{
                onChange: z
                  .string()
                  .min(1, validationMessage("validation.agentModelSelectionRequired")),
              }}
            >
              {(f) => (
                <f.Select
                  label={t("embedding")}
                  placeholder={t("embeddingPlaceholder")}
                  required
                  disabled={embeddingModels.length === 0}
                  value={f.state.value || null}
                  items={embeddingModels}
                  description={
                    embeddingModels.length === 0
                      ? t("noEmbeddingModel")
                      : editing
                        ? t("switchHint")
                        : undefined
                  }
                />
              )}
            </form.AppField>
            <form.AppField name="rerankModelId">
              {(f) => (
                <f.Select
                  label={t("rerank")}
                  items={[{ value: "none", label: t("none") }, ...rerankModels]}
                  value={f.state.value ?? "none"}
                  onValueChange={(v) => f.handleChange(v === "none" ? null : v)}
                  description={rerankModels.length === 0 ? t("noRerankModel") : t("rerankHint")}
                />
              )}
            </form.AppField>
          </div>
        </div>

        <div className="space-y-4 border-t border-border/60 pt-5">
          <div className="space-y-1">
            <h3 className="text-sm font-medium">{t("sectionChunking")}</h3>
            <p className="text-xs text-muted-foreground">{t("chunkingHint")}</p>
          </div>
          <form.AppField name="chunkStrategy">
            {(f) => (
              <f.Segmented
                fullWidth
                label={t("chunkStrategy")}
                items={knowledgeChunkStrategies.map((value) => ({
                  value,
                  label: t(`strategies.${value}`),
                }))}
              />
            )}
          </form.AppField>
          {chunkStrategy === "structure" && (
            <form.AppField
              name="parentMaxChars"
              validators={{ onChange: knowledgeIndexFields.parentMaxChars.unwrap() }}
            >
              {(f) => (
                <f.Number
                  label={t("parentMaxChars")}
                  placeholder={String(indexDefaults.parentMaxChars)}
                  description={t("parentMaxCharsHint")}
                  required
                  min={400}
                  max={8000}
                  step={1}
                />
              )}
            </form.AppField>
          )}
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <form.AppField
              name="chunkSize"
              validators={{
                onChange: z
                  .int()
                  .min(32, validationMessage("validation.knowledgeWindow"))
                  .max(4096, validationMessage("validation.knowledgeWindow")),
              }}
            >
              {(f) => (
                <f.Number
                  label={t("size")}
                  placeholder="512"
                  description={t("sizeHint")}
                  required
                  min={32}
                  max={4096}
                  step={1}
                />
              )}
            </form.AppField>
            <form.AppField
              name="chunkOverlap"
              validators={{
                onChangeListenTo: ["chunkSize"],
                onChange: ({ value, fieldApi }) =>
                  Number.isInteger(value) &&
                  value >= 0 &&
                  value <= Math.floor(fieldApi.form.getFieldValue("chunkSize") / 2)
                    ? undefined
                    : validationMessage("validation.knowledgeWindow"),
              }}
            >
              {(f) => (
                <f.Number
                  label={t("overlap")}
                  placeholder="64"
                  description={t("overlapHint")}
                  required
                  min={0}
                  max={maxOverlap}
                  step={1}
                />
              )}
            </form.AppField>
          </div>
        </div>
        <div className="space-y-4 border-t border-border/60 pt-5">
          <h3 className="text-sm font-medium">{t("sectionRetrieval")}</h3>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <form.AppField
              name="retrievalTopK"
              validators={{
                onChange: z
                  .int(t("invalidTopK"))
                  .min(1, t("invalidTopK"))
                  .max(20, t("invalidTopK")),
              }}
            >
              {(f) => (
                <f.Number
                  label={t("retrievalTopK")}
                  placeholder="5"
                  description={t("retrievalTopKHint")}
                  required
                  min={1}
                  max={20}
                  step={1}
                />
              )}
            </form.AppField>
            <form.AppField
              name="excerptMaxChars"
              validators={{ onChange: knowledgeIndexFields.excerptMaxChars.unwrap() }}
            >
              {(f) => (
                <f.Number
                  label={t("excerptMaxChars")}
                  placeholder={String(indexDefaults.excerptMaxChars)}
                  description={t("excerptMaxCharsHint")}
                  required
                  min={100}
                  max={8000}
                  step={50}
                />
              )}
            </form.AppField>
            <form.AppField name="minScore">
              {(f) => (
                <f.Number
                  label={t("minScore")}
                  description={t("minScoreHint")}
                  min={0}
                  max={1}
                  step={0.05}
                  format={{ maximumFractionDigits: 3 }}
                />
              )}
            </form.AppField>
            <form.AppField
              name="rerankMinScore"
              validators={{
                onChange: z.number().min(0).max(1),
              }}
            >
              {(f) => (
                <f.Number
                  label={t("rerankMinScore")}
                  placeholder="0.05"
                  description={t("rerankMinScoreHint")}
                  required
                  min={0}
                  max={1}
                  step={0.01}
                  format={{ maximumFractionDigits: 3 }}
                />
              )}
            </form.AppField>
          </div>
        </div>
      </form.Sheet>
    </form.AppForm>
  );
}
