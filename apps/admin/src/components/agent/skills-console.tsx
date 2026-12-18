import { PERMISSIONS, type PermissionCode } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableEmpty,
  DataTableFacetedFilter,
  type DataTableFacetedFilterOption,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useHasPermission } from "../../lib/authz";
import { useConfirmAction } from "../../lib/confirm-action";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { AdminDataTable } from "../admin-data-table";
import { Can } from "../can";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import { rowActionIcons } from "../row-action-icons";
import { AdminPage } from "../server-data-table";
import { type AgentSkillItem, SkillFormDialog } from "./skill-form-dialog";

const EMPTY_SKILLS: AgentSkillItem[] = [];
const MAX_VISIBLE_PERMISSION_TAGS = 2;

export function AgentSkillsConsole({ impersonated = false }: { impersonated?: boolean }) {
  const t = useTranslations("agent.skills");
  const tCommon = useTranslations("system.common");
  const tPermissions = useTranslations("permissions");
  const formatDateTime = useAdminDateTime();
  const canCreate = useHasPermission(PERMISSIONS.AGENT_SKILL_CREATE);
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_SKILL_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_SKILL_DELETE);

  const skillsQuery = $api.useQuery("get", "/api/agents/skills", {}, { enabled: !impersonated });
  const permissionsQuery = $api.useQuery(
    "get",
    "/api/permissions",
    {},
    { enabled: !impersonated && (canCreate || canUpdate) },
  );

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<AgentSkillItem | null>(null);
  const deleteConfirm = useConfirmAction<AgentSkillItem>();

  const statusOptions = useMemo<DataTableFacetedFilterOption[]>(
    () => [
      { value: "active", label: t("statusActive") },
      { value: "disabled", label: t("statusDisabled") },
    ],
    [t],
  );

  const getPermissionLabel = (code: string) => {
    try {
      return tPermissions(code as PermissionCode);
    } catch {
      return code;
    }
  };

  const columns: DataTableColumnDefList<AgentSkillItem> = [
    {
      accessorKey: "name",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("name")} />,
      meta: { label: t("name") },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="font-medium">{row.original.name}</div>
          <p className="line-clamp-1 max-w-md text-xs text-muted-foreground">
            {row.original.description}
          </p>
        </div>
      ),
    },
    {
      accessorKey: "slug",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("slug")} />,
      meta: { label: t("slug") },
      cell: ({ row }) => (
        <code className="rounded bg-muted/60 px-1.5 py-0.5 text-xs text-muted-foreground">
          {row.original.slug}
        </code>
      ),
    },
    {
      accessorKey: "status",
      header: tCommon("status"),
      meta: { label: tCommon("status") },
      filterFn: "inArray",
      enableSorting: false,
      cell: ({ row }) => (
        <DictBadge variant={row.original.status === "active" ? "success" : "secondary"}>
          {row.original.status === "active" ? t("statusActive") : t("statusDisabled")}
        </DictBadge>
      ),
    },
    {
      id: "requiredPermissions",
      accessorFn: (row) => row.requiredPermissions.join(" "),
      header: t("requiredPermissions"),
      meta: { label: t("requiredPermissions") },
      enableSorting: false,
      cell: ({ row }) => {
        const codes = row.original.requiredPermissions;
        if (codes.length === 0) {
          return <span className="text-xs text-muted-foreground">{t("noPermissions")}</span>;
        }
        const visible = codes.slice(0, MAX_VISIBLE_PERMISSION_TAGS);
        const remaining = codes.length - visible.length;
        return (
          <div className="flex flex-wrap items-center gap-1">
            {visible.map((code) => (
              <Badge key={code} variant="secondary" className="font-normal">
                {getPermissionLabel(code)}
              </Badge>
            ))}
            {remaining > 0 ? (
              <Badge variant="outline" className="tabular-nums">
                {t("morePermissions", { count: remaining })}
              </Badge>
            ) : null}
          </div>
        );
      },
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("updatedAt")} />,
      meta: { label: t("updatedAt") },
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {formatDateTime(row.original.updatedAt)}
        </span>
      ),
    },
    createActionsColumn<AgentSkillItem>({
      header: tCommon("actions"),
      maxInline: 1,
      actions: () => [
        {
          id: "edit",
          label: tCommon("edit"),
          hidden: !canUpdate || impersonated,
          onSelect: (targetRow) => {
            setEditingSkill(targetRow.original);
            setDialogOpen(true);
          },
        },
        { type: "separator" },
        {
          id: "delete",
          label: tCommon("delete"),
          menuIcon: rowActionIcons.delete,
          hidden: !canDelete || impersonated,
          destructive: true,
          onSelect: (targetRow) => deleteConfirm.request(targetRow.original),
        },
      ],
    }),
  ];

  if (impersonated) {
    return (
      <AdminPage description={t("description")} title={t("title")}>
        <Alert>
          <AlertTitle>{t("impersonationBlockedTitle")}</AlertTitle>
          <AlertDescription>{t("impersonationBlockedDescription")}</AlertDescription>
        </Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      actions={
        <Can permission={PERMISSIONS.AGENT_SKILL_CREATE}>
          <Button
            onClick={() => {
              setEditingSkill(null);
              setDialogOpen(true);
            }}
            size="sm"
          >
            {t("create")}
          </Button>
        </Can>
      }
      description={t("description")}
      title={t("title")}
    >
      {skillsQuery.isError ? (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void skillsQuery.refetch()} />
      ) : null}

      <AdminDataTable
        columns={columns}
        data={skillsQuery.data ?? EMPTY_SKILLS}
        enableColumnResizing
        enablePagination={false}
        getRowId={(row) => row.slug}
        loading={skillsQuery.isPending}
        preferenceKey="agent-skills"
      >
        <DataTableToolbar>
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <DataTableSearch aria-label={t("searchAria")} placeholder={t("searchPlaceholder")} />
            <DataTableFacetedFilter
              columnId="status"
              options={statusOptions}
              title={tCommon("status")}
            />
          </div>
          <div className="flex items-center gap-2">
            <DataTableViewOptions />
          </div>
        </DataTableToolbar>

        <DataTableContent
          empty={
            <DataTableEmpty
              action={
                canCreate ? (
                  <Button
                    onClick={() => {
                      setEditingSkill(null);
                      setDialogOpen(true);
                    }}
                    size="sm"
                    variant="outline"
                  >
                    {t("create")}
                  </Button>
                ) : undefined
              }
              description={t("emptyDescription")}
              title={t("emptyTitle")}
            />
          }
        />
      </AdminDataTable>

      <SkillFormDialog
        editingSkill={editingSkill}
        onOpenChange={setDialogOpen}
        open={dialogOpen}
        permissions={permissionsQuery.data?.items}
      />

      <ConfirmActionDialog
        confirmText={tCommon("deleteConfirm")}
        controller={deleteConfirm}
        description={(target) => t("deleteDescription", { name: target.name, slug: target.slug })}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/skills/{slug}", {
                params: { path: { slug: target.slug } },
              }),
            {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted", { name: target.name }),
              invalidateKeys: INVALIDATE_SCOPES.agentSkills,
            },
          )
        }
        title={t("deleteTitle")}
      />
    </AdminPage>
  );
}
