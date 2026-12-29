import { PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableContent,
  DataTablePagination,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { Can } from "../../auth/can";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { AdminDataTable } from "../../table/admin-data-table";
import { rowActionIcons } from "../../table/row-action-icons";
import { DatasetSheet, RegressionDialog, type Dataset } from "./evaluation-forms";
import { RegressionHistory } from "./regression-history";

const empty: Dataset[] = [];
export function EvaluationDatasets() {
  const t = useTranslations("agent.evaluations");
  const common = useTranslations("system.common");
  const date = useAdminDateTime();
  const query = $api.useQuery("get", "/api/agents/evaluations/datasets");
  const [editing, setEditing] = useState<Dataset | "create" | null>(null);
  const [selected, setSelected] = useState<string>();
  const [running, setRunning] = useState(false);
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_EVALUATION_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_EVALUATION_DELETE);
  const canRun = useHasPermission(PERMISSIONS.AGENT_EVALUATION_RUN);
  const confirm = useConfirmAction<Dataset>();
  const active = query.data?.items.find((item) => item.id === selected);
  const columns: DataTableColumnDefList<Dataset> = [
    {
      accessorKey: "name",
      header: t("datasetName"),
      cell: ({ row }) => (
        <div className="grid max-w-sm gap-1">
          <span className="font-medium">{row.original.name}</span>
          <span className="truncate text-xs text-muted-foreground">{row.original.description}</span>
        </div>
      ),
    },
    {
      accessorKey: "agentSlug",
      header: t("defaultAgent"),
      cell: ({ row }) => row.original.agentSlug ?? "—",
    },
    {
      id: "cases",
      header: t("cases"),
      cell: ({ row }) => t("caseCount", { count: row.original.cases.length }),
    },
    {
      accessorKey: "updatedAt",
      header: t("updated"),
      cell: ({ row }) => date(row.original.updatedAt),
    },
    createActionsColumn<Dataset>({
      rowLabel: ({ original }) => original.name,
      header: common("actions"),
      maxInline: 2,
      actions: [
        { id: "history", label: t("history"), onSelect: (row) => setSelected(row.original.id) },
        {
          id: "run",
          label: t("trigger"),
          hidden: !canRun,
          onSelect: (row) => {
            setSelected(row.original.id);
            setRunning(true);
          },
        },
        {
          id: "edit",
          label: common("edit"),
          hidden: !canUpdate,
          onSelect: (row) => setEditing(row.original),
        },
        {
          id: "delete",
          label: common("delete"),
          menuIcon: rowActionIcons.delete,
          destructive: true,
          hidden: !canDelete,
          onSelect: (row) => confirm.request(row.original),
        },
      ],
    }),
  ];
  return (
    <div className="space-y-4">
      {query.isError && (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
      )}
      {active ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" size="sm" onClick={() => setSelected(undefined)}>
              {t("back")}
            </Button>
            <h2 className="flex-1 font-medium">{active.name}</h2>
            <Can permission={PERMISSIONS.AGENT_EVALUATION_RUN}>
              <Button size="sm" onClick={() => setRunning(true)}>
                {t("trigger")}
              </Button>
            </Can>
          </div>
          <RegressionHistory id={active.id} />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{t("synthetic")}</p>
            <Can permission={PERMISSIONS.AGENT_EVALUATION_CREATE}>
              <Button size="sm" disabled={!query.data} onClick={() => setEditing("create")}>
                {t("create")}
              </Button>
            </Can>
          </div>
          <AdminDataTable
            preferenceKey="evaluation-datasets"
            columns={columns}
            data={query.data?.items ?? empty}
            loading={query.isPending}
            getRowId={(row) => row.id}
          >
            <DataTableContent />
            <DataTablePagination />
          </AdminDataTable>
        </>
      )}
      {running && active && query.data && (
        <RegressionDialog dataset={active} options={query.data} onClose={() => setRunning(false)} />
      )}
      {editing && query.data && (
        <DatasetSheet
          editing={editing === "create" ? null : editing}
          options={query.data}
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
              api.DELETE("/api/agents/evaluations/datasets/{id}", {
                params: { path: { id: item.id } },
              }),
            {
              fallbackError: t("saveFailed"),
              successMessage: t("deleted"),
              invalidateKeys: INVALIDATE_SCOPES.evaluations,
            },
          )
        }
      />
    </div>
  );
}
