import { PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableContent,
  DataTableSearch,
  DataTableToolbar,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useHasPermission } from "../../lib/authz";
import { useConfirmAction } from "../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { AdminDataTable } from "../admin-data-table";
import { Can } from "../can";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import { rowActionIcons } from "../row-action-icons";
import { AdminPage } from "../server-data-table";
import { DefinitionSheet, type Definition } from "./definition-sheet";

const empty: Definition[] = [];
export function AgentDefinitionsConsole({ impersonated = false }: { impersonated?: boolean }) {
  const t = useTranslations("agent.definitions");
  const common = useTranslations("system.common");
  const skills = useTranslations("agent.skills");
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_DEFINITION_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_DEFINITION_DELETE);
  const list = $api.useQuery("get", "/api/agents/definitions", {}, { enabled: !impersonated });
  const options = $api.useQuery(
    "get",
    "/api/agents/definitions/options",
    {},
    { enabled: !impersonated },
  );
  const [editing, setEditing] = useState<Definition | "create" | null>(null);
  const confirm = useConfirmAction<Definition>();
  if (impersonated) return <AdminPage title={t("title")}>{t("blocked")}</AdminPage>;
  const columns: DataTableColumnDefList<Definition> = [
    {
      accessorKey: "name",
      header: t("name"),
      cell: ({ row: { original: item } }) => (
        <div className="grid gap-1">
          <div className="flex items-center gap-2 font-medium">
            {item.name}
            {item.isBuiltin && <Badge variant="outline">{t("builtin")}</Badge>}
          </div>
          <span className="max-w-64 truncate text-xs text-muted-foreground">
            {item.description}
          </span>
        </div>
      ),
    },
    {
      accessorKey: "slug",
      header: t("slug"),
      cell: ({ row }) => <code className="text-xs">{row.original.slug}</code>,
    },
    {
      accessorKey: "status",
      header: common("status"),
      cell: ({ row }) =>
        row.original.status === "active" ? (
          <DictBadge variant="success">{skills("statusActive")}</DictBadge>
        ) : (
          <DictBadge variant="secondary">{skills("statusDisabled")}</DictBadge>
        ),
    },
    {
      id: "model",
      header: t("model"),
      cell: ({ row }) => {
        const config = row.original.modelConfig;
        if (!config) return t("global");
        const model = options.data?.models.find((m) => m.id === config.modelId);
        return model?.displayName || model?.name || "—";
      },
    },
    {
      id: "resources",
      header: t("resources"),
      cell: ({ row: { original: item } }) =>
        t("counts", {
          tools: item.tools.length,
          skills: item.skillIds.length + Number(item.departmentAuditSkill),
          servers: item.mcpServerIds.length,
          bases: item.knowledgeBaseIds.length,
          delegates: item.delegateAgentSlugs.length,
        }),
    },
    {
      id: "roles",
      header: t("roles"),
      cell: ({ row }) => {
        const ids = row.original.allowedRoleIds;
        if (!ids.length) return t("all");
        const names = options.data?.roles
          .filter((role) => ids.includes(role.id))
          .map((role) => role.name);
        return (
          <span title={names?.join(", ")}>
            {ids.length === 1 && names?.length ? names[0] : t("roleCount", { count: ids.length })}
          </span>
        );
      },
    },
    createActionsColumn<Definition>({
      header: common("actions"),
      maxInline: 1,
      actions: (row) => [
        {
          id: "edit",
          label: common("edit"),
          hidden: !canUpdate || !options.data,
          onSelect: (target) => setEditing(target.original),
        },
        {
          id: "delete",
          menuIcon: rowActionIcons.delete,
          label: common("delete"),
          destructive: true,
          hidden: !canDelete || row.original.isBuiltin,
          onSelect: (target) => confirm.request(target.original),
        },
      ],
    }),
  ];
  return (
    <AdminPage
      title={t("title")}
      actions={
        <Can permission={PERMISSIONS.AGENT_DEFINITION_CREATE}>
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
        columns={columns}
        data={list.data ?? empty}
        loading={list.isPending}
        getRowId={(row) => row.slug}
        enablePagination={false}
        preferenceKey="agent-definitions"
      >
        <DataTableToolbar>
          <DataTableSearch aria-label={t("search")} placeholder={t("search")} />
        </DataTableToolbar>
        <DataTableContent />
      </AdminDataTable>
      {editing && options.data && (
        <DefinitionSheet
          editing={editing === "create" ? null : editing}
          options={options.data}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmActionDialog
        controller={confirm}
        confirmText={common("deleteConfirm")}
        title={t("deleteTitle")}
        description={(item) => t("deleteDescription", { name: item.name })}
        onConfirm={(item, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/definitions/{slug}", {
                params: { path: { slug: item.slug } },
              }),
            {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted"),
              invalidateKeys: INVALIDATE_SCOPES.agentDefinitions,
            },
          )
        }
      />
    </AdminPage>
  );
}
