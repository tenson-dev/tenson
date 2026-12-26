import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS, validationMessage } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableContent,
  DataTableSearch,
  DataTableToolbar,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { Can } from "../../auth/can";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { useAdminForm, useDialogFormAction } from "../../form/admin-form";
import { AdminDataTable } from "../../table/admin-data-table";
import { rowActionIcons } from "../../table/row-action-icons";
import { AdminPage } from "../../table/server-data-table";
import { KnowledgeDocuments } from "./knowledge-documents";

type Base = ApiComponents["schemas"]["KnowledgeBase"];
type Options = ApiComponents["schemas"]["KnowledgeOptions"];
const empty: Base[] = [];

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
  const notice = (
    <>
      {(list.isError || options.isError) && (
        <QueryErrorAlert
          message={t("loadFailed")}
          onRetry={() => void Promise.all([list.refetch(), options.refetch()])}
        />
      )}
      {options.data && !options.data.knowledgeReady && (
        <Alert>
          <AlertDescription>
            {t("notReady")}{" "}
            <Can permission={PERMISSIONS.AGENT_SETTING_READ}>
              <Link
                to="/agent/settings"
                search={{ group: "scenes" }}
                className="font-medium text-foreground"
              >
                {t("openScenes")}
              </Link>
            </Can>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
  const sheet = editing && options.data && (
    <KnowledgeSheet
      editing={editing === "create" ? null : editing}
      options={options.data}
      close={() => setEditing(null)}
    />
  );
  if (active) {
    return (
      <>
        <KnowledgeDocuments
          base={active}
          options={options.data}
          notice={notice}
          onEdit={update && options.data ? () => setEditing(active) : undefined}
          back={() => onOpen()}
        />
        {sheet}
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
      {notice}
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
      {sheet}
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
  const action = useDialogFormAction(close);
  const form = useAdminForm({
    defaultValues: {
      name: editing?.name ?? "",
      description: editing?.description ?? "",
      deptId: editing?.deptId ?? 0,
      allowedRoleIds: editing?.allowedRoleIds ?? [],
    },
    onSubmit: async ({ value: body }) => {
      const config = {
        fallbackError: t("failedAction"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.knowledge,
      };
      if (editing)
        await action.run(
          (api) =>
            api.PUT("/api/agents/knowledge/{id}", { params: { path: { id: editing.id } }, body }),
          config,
        );
      else await action.run((api) => api.POST("/api/agents/knowledge", { body }), config);
    },
  });
  return (
    <form.AppForm>
      <form.Sheet
        title={t(editing ? "edit" : "create")}
        onClose={close}
        submitLabel={common("save")}
      >
        <div className="space-y-4">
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
      </form.Sheet>
    </form.AppForm>
  );
}
