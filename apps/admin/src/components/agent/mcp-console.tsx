import { PERMISSIONS } from "@workspace/shared";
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
import { McpDiscoverySheet } from "./mcp-discovery-sheet";
import { type AgentMcpServerItem, McpServerFormDialog } from "./mcp-server-form-dialog";

const EMPTY_SERVERS: AgentMcpServerItem[] = [];

export function AgentMcpConsole({ impersonated = false }: { impersonated?: boolean }) {
  const t = useTranslations("agent.mcp");
  const tCommon = useTranslations("system.common");
  const formatDateTime = useAdminDateTime();
  const canCreate = useHasPermission(PERMISSIONS.AGENT_MCP_CREATE);
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_MCP_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_MCP_DELETE);
  const canTest = useHasPermission(PERMISSIONS.AGENT_MCP_TEST);

  const serversQuery = $api.useQuery(
    "get",
    "/api/agents/mcp-servers",
    {},
    { enabled: !impersonated },
  );
  const permissionsQuery = $api.useQuery(
    "get",
    "/api/permissions",
    {},
    { enabled: !impersonated && (canCreate || canUpdate) },
  );

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<AgentMcpServerItem | null>(null);
  const [discoverySlug, setDiscoverySlug] = useState<string | null>(null);
  const deleteConfirm = useConfirmAction<AgentMcpServerItem>();

  const servers = serversQuery.data ?? EMPTY_SERVERS;
  const discoveryServer = useMemo(
    () => servers.find((item) => item.slug === discoverySlug) ?? null,
    [servers, discoverySlug],
  );

  const statusOptions = useMemo<DataTableFacetedFilterOption[]>(
    () => [
      { value: "active", label: t("statusActive") },
      { value: "disabled", label: t("statusDisabled") },
    ],
    [t],
  );

  const transportOptions = useMemo<DataTableFacetedFilterOption[]>(
    () => [
      { value: "http", label: t("transportHttp") },
      { value: "sse", label: t("transportSse") },
    ],
    [t],
  );

  const columns: DataTableColumnDefList<AgentMcpServerItem> = [
    {
      accessorKey: "name",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("name")} />,
      meta: { label: t("name") },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="font-medium">{row.original.name}</div>
          {row.original.description ? (
            <p className="line-clamp-1 max-w-xs text-xs text-muted-foreground">
              {row.original.description}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "slug",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("slug")} />,
      meta: { label: t("slug") },
      cell: ({ row }) => (
        <code className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
          {row.original.slug}
        </code>
      ),
    },
    {
      accessorKey: "transport",
      header: t("filterTransport"),
      meta: { label: t("filterTransport") },
      filterFn: "inArray",
      enableSorting: false,
      cell: ({ row }) => (
        <Badge className="font-mono text-[11px] uppercase" variant="outline">
          {row.original.transport}
        </Badge>
      ),
    },
    {
      accessorKey: "url",
      header: t("url"),
      meta: { label: t("url") },
      enableSorting: false,
      cell: ({ row }) => (
        <code
          className="block max-w-xs truncate font-mono text-xs text-muted-foreground"
          title={row.original.url}
        >
          {row.original.url}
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
      id: "tools",
      header: t("colTools"),
      meta: { label: t("colTools") },
      enableSorting: false,
      cell: ({ row }) => {
        const total = row.original.toolPolicy.length;
        const enabled = row.original.toolPolicy.filter((item) => item.enabled).length;
        if (total === 0) {
          return <span className="text-xs text-muted-foreground">{t("noToolsApproved")}</span>;
        }
        return (
          <Badge className="tabular-nums" variant={enabled > 0 ? "secondary" : "outline"}>
            {t("toolsCount", { enabled, total })}
          </Badge>
        );
      },
    },
    {
      id: "authHeaderNames",
      header: t("colAuthHeaders"),
      meta: { label: t("colAuthHeaders") },
      enableSorting: false,
      cell: ({ row }) => {
        const names = row.original.authHeaderNames;
        if (names.length === 0) {
          return <span className="text-xs text-muted-foreground">{t("authHeadersNone")}</span>;
        }
        return (
          <div className="flex flex-wrap items-center gap-1">
            {names.map((name) => (
              <Badge className="font-mono text-[11px] font-normal" key={name} variant="secondary">
                {name}
              </Badge>
            ))}
          </div>
        );
      },
    },
    {
      accessorKey: "lastTestedAt",
      header: t("colLastTest"),
      meta: { label: t("colLastTest") },
      enableSorting: false,
      cell: ({ row }) => {
        const { lastTestedAt, lastTestError } = row.original;
        if (!lastTestedAt) {
          return <span className="text-xs text-muted-foreground">{t("neverTested")}</span>;
        }
        return (
          <div className="space-y-0.5">
            <DictBadge
              title={lastTestError ?? undefined}
              variant={lastTestError ? "destructive" : "success"}
            >
              {lastTestError ? t("testFailedBadge") : t("testPassed")}
            </DictBadge>
            <div className="text-[11px] text-muted-foreground">{formatDateTime(lastTestedAt)}</div>
          </div>
        );
      },
    },
    createActionsColumn<AgentMcpServerItem>({
      header: tCommon("actions"),
      maxInline: 2,
      actions: () => [
        {
          id: "discover",
          label: t("discoverAction"),
          hidden: (!canTest && !canUpdate) || impersonated,
          onSelect: (targetRow) => setDiscoverySlug(targetRow.original.slug),
        },
        {
          id: "edit",
          label: tCommon("edit"),
          hidden: !canUpdate || impersonated,
          onSelect: (targetRow) => {
            setEditingServer(targetRow.original);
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
        <Can permission={PERMISSIONS.AGENT_MCP_CREATE}>
          <Button
            onClick={() => {
              setEditingServer(null);
              setDialogOpen(true);
            }}
            size="sm"
            type="button"
          >
            {t("create")}
          </Button>
        </Can>
      }
      description={t("description")}
      title={t("title")}
    >
      {serversQuery.isError ? (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void serversQuery.refetch()} />
      ) : null}

      <AdminDataTable
        columns={columns}
        data={servers}
        enableColumnResizing
        enablePagination={false}
        getRowId={(row) => row.slug}
        loading={serversQuery.isPending}
        preferenceKey="agent-mcp-servers"
      >
        <DataTableToolbar>
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <DataTableSearch aria-label={t("searchAria")} placeholder={t("searchPlaceholder")} />
            <DataTableFacetedFilter
              columnId="transport"
              options={transportOptions}
              title={t("filterTransport")}
            />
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
                      setEditingServer(null);
                      setDialogOpen(true);
                    }}
                    size="sm"
                    type="button"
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

      <McpServerFormDialog
        editingServer={editingServer}
        onOpenChange={setDialogOpen}
        open={dialogOpen}
        permissions={permissionsQuery.data?.items}
      />

      <McpDiscoverySheet
        onOpenChange={(next) => {
          if (!next) setDiscoverySlug(null);
        }}
        open={discoveryServer !== null}
        server={discoveryServer}
      />

      <ConfirmActionDialog
        confirmText={tCommon("deleteConfirm")}
        controller={deleteConfirm}
        description={(target) => t("deleteDescription", { name: target.name, slug: target.slug })}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/mcp-servers/{slug}", {
                params: { path: { slug: target.slug } },
              }),
            {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted", { name: target.name }),
              invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
            },
          )
        }
        title={t("deleteTitle")}
      />
    </AdminPage>
  );
}
