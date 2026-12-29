import type { ApiComponents } from "@tenson/api-client";
import { feedbackTags } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableContent,
  DataTableFacetedFilter,
  DataTablePagination,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@tenson/ui/components/tabs";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { useAdminFormat } from "../../../lib/i18n/format";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { LogDateRangeFilter } from "../../logs/log-date-range-filter";
import { AdminDataTable } from "../../table/admin-data-table";
import { ServerDataTable } from "../../table/server-data-table";
import { AgentRunDetailSheet } from "../runs/run-detail-sheet";
import type { agentRunsTableSearch } from "../runs/run-search";
import { EvaluationVersion } from "./evaluation-version";

type Overview = ApiComponents["schemas"]["EvaluationOverview"];
type LowScore = ApiComponents["schemas"]["LowScore"];
type Group = Omit<Overview["trend"][number], "date"> & {
  label: string;
  key: string;
  definitionVersionNumber?: number | null;
};
const dimensions = [
  ["trend", "date"],
  ["byAgent", "agent"],
  ["byVersion", "agentAndVersion"],
  ["byModel", "model"],
] as const;
function Breakdown({ data }: { data: Overview }) {
  const t = useTranslations("agent.evaluations");
  const { formatNumber } = useAdminFormat();
  const rate = (value: number | null) =>
    value === null ? "—" : formatNumber(value, { style: "percent", maximumFractionDigits: 1 });
  const score = (value: number | null) =>
    value === null ? "—" : formatNumber(value, { maximumFractionDigits: 3 });
  const { summary } = data;
  const groups = {
    trend: data.trend.map((row) => ({ ...row, key: row.date, label: row.date })).reverse(),
    byAgent: data.byAgent.map((row) => ({ ...row, key: row.agentId, label: row.agentId })),
    byVersion: data.byVersion.map((row) => ({
      ...row,
      key: `${row.agentId}:${row.definitionVersionNumber}`,
      label: row.agentId,
    })),
    byModel: data.byModel.map((row) => ({
      ...row,
      key: row.modelId ?? "",
      label: row.modelName || row.modelId || "—",
    })),
  };
  return (
    <>
      <dl className="grid gap-3 sm:grid-cols-3">
        {(
          [
            ["approval", rate(summary.approvalRate), summary.feedbackCount],
            ["rulePass", rate(summary.rulePassRate), summary.ruleCount],
            ["judgeAvg", score(summary.avgJudgeScore), summary.judgeCount],
          ] as const
        ).map(([key, value, count]) => (
          <div key={key} className="space-y-2 rounded-xl border p-4">
            <dt className="text-sm text-muted-foreground">{t(key)}</dt>
            <dd className="flex items-baseline justify-between gap-2 tabular-nums">
              <span className="text-2xl font-semibold">{value}</span>
              <span className="text-xs text-muted-foreground">{t("samples", { count })}</span>
            </dd>
          </div>
        ))}
      </dl>
      <Tabs defaultValue="trend" className="gap-3">
        <TabsList aria-label={t("breakdown")}>
          {dimensions.map(([key]) => (
            <TabsTrigger key={key} value={key}>
              {t(key)}
            </TabsTrigger>
          ))}
        </TabsList>
        {dimensions.map(([key, header]) => (
          <TabsContent key={key} value={key}>
            <AdminDataTable<Group>
              preferenceKey={`evaluation-${key}`}
              data={groups[key]}
              getRowId={(row) => row.key}
              columns={[
                {
                  accessorKey: "label",
                  header: t(header),
                  cell: ({ row: { original } }) =>
                    original.definitionVersionNumber === undefined ? (
                      original.label
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        {original.label}{" "}
                        <EvaluationVersion
                          run={{ definitionVersionNumber: original.definitionVersionNumber }}
                        />
                      </span>
                    ),
                },
                {
                  accessorKey: "totalCount",
                  header: t("count"),
                  cell: ({ row }) => formatNumber(row.original.totalCount),
                },
                {
                  accessorKey: "approvalRate",
                  header: t("approval"),
                  cell: ({ row }) => rate(row.original.approvalRate),
                },
                {
                  accessorKey: "rulePassRate",
                  header: t("rulePass"),
                  cell: ({ row }) => rate(row.original.rulePassRate),
                },
                {
                  accessorKey: "avgJudgeScore",
                  header: t("judgeAvg"),
                  cell: ({ row }) => score(row.original.avgJudgeScore),
                },
              ]}
            >
              <DataTableContent />
              {groups[key].length > 10 && <DataTablePagination />}
            </AdminDataTable>
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}

function DimensionFilter({
  title,
  value,
  options,
  onChange,
}: {
  title: string;
  value?: string;
  options: { label: string; value: string }[];
  onChange: (value?: string) => void;
}) {
  const items = [{ label: title, value: "" }, ...options];
  return (
    <Select items={items} value={value ?? ""} onValueChange={(next) => onChange(next || undefined)}>
      <SelectTrigger aria-label={title} className="w-44">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function QualityOverview({
  controls,
}: {
  controls: ReturnType<typeof agentRunsTableSearch.createControls>;
}) {
  const t = useTranslations("agent.evaluations");
  const runs = useTranslations("agent.runs");
  const feedback = useTranslations("shell.copilot.feedback");
  const labels = new Map<string, string>([
    ...feedbackTags.map((tag) => [tag, feedback(tag)] as const),
    ...(
      [
        "runtime_guard_pass",
        "approval_outcome",
        "task_execution_success",
        "relevance",
        "tool_selection",
        "permission",
        "skill",
        "redaction",
        "data_scope",
      ] as const
    ).map((key) => [key, t(key)] as const),
  ]);
  const date = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const { search, updateSearch, tableState } = controls;
  const { page, pageSize, agentId, modelId, source, startAt, endBefore, endAt } = search;
  const filters = { agentId, modelId, startAt, endBefore, endAt };
  const stats = $api.useQuery("get", "/api/agents/evaluations/overview", {
    params: { query: filters },
  });
  const options = $api.useQuery(
    "get",
    "/api/agents/evaluations/overview",
    { params: { query: { startAt, endBefore, endAt } } },
    { enabled: !!(agentId || modelId) },
  );
  const choices = agentId || modelId ? options.data : stats.data;
  const low = $api.useQuery("get", "/api/agents/evaluations/low-scores", {
    params: { query: { ...filters, page, pageSize, source } },
  });
  const [run, setRun] = useState<string | null>(null);
  const columns: DataTableColumnDefList<LowScore> = [
    {
      accessorKey: "createdAt",
      header: t("date"),
      cell: ({ row }) => date(row.original.createdAt),
    },
    {
      accessorKey: "agentId",
      header: t("agent"),
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2">
          {row.original.agentId} <EvaluationVersion run={row.original} />
        </span>
      ),
    },
    {
      accessorKey: "modelName",
      header: t("model"),
      cell: ({ row }) => row.original.modelName || row.original.modelId || "—",
    },
    { accessorKey: "source", header: t("source"), cell: ({ row }) => t(row.original.source) },
    {
      accessorKey: "name",
      header: t("criterion"),
      cell: ({ row }) => labels.get(row.original.name) ?? "—",
    },
    {
      accessorKey: "score",
      header: t("score"),
      cell: ({ row }) => formatNumber(row.original.score),
    },
    {
      accessorKey: "comment",
      header: t("notes"),
      cell: ({ row }) => (
        <div className="max-w-72 break-words whitespace-normal">
          {[...row.original.tags.map((tag) => labels.get(tag) ?? tag), row.original.comment]
            .filter(Boolean)
            .join(" · ") || "—"}
        </div>
      ),
    },
    { accessorKey: "userName", header: runs("colActor") },
    { accessorKey: "deptName", header: runs("colDepartment") },
    createActionsColumn<LowScore>({
      rowLabel: ({ original }) => `${original.agentId} (#${original.id})`,
      header: runs("colActions"),
      maxInline: 1,
      actions: [
        { id: "detail", label: runs("viewDetail"), onSelect: (row) => setRun(row.original.runId) },
      ],
    }),
  ];
  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <LogDateRangeFilter
          startAt={startAt}
          endAt={endAt}
          endBefore={endBefore}
          onChange={(patch) => updateSearch({ ...patch, page: 1 })}
        />
        <DimensionFilter
          title={t("allAgents")}
          value={agentId}
          options={choices?.byAgent.map(({ agentId: id }) => ({ value: id, label: id })) ?? []}
          onChange={(value) => updateSearch({ agentId: value, page: 1 })}
        />
        <DimensionFilter
          title={t("allModels")}
          value={modelId}
          options={
            choices?.byModel.flatMap(({ modelId: id, modelName }) =>
              id ? [{ value: id, label: modelName || id }] : [],
            ) ?? []
          }
          onChange={(value) => updateSearch({ modelId: value, page: 1 })}
        />
      </div>
      {(stats.isError || options.isError) && (
        <QueryErrorAlert
          message={t("loadFailed")}
          onRetry={() => void Promise.all([stats.refetch(), options.refetch()])}
        />
      )}
      {stats.data && <Breakdown data={stats.data} />}
      <h2 className="font-semibold">{t("triage")}</h2>
      <ServerDataTable
        columns={columns}
        preferenceKey="evaluation-low-scores"
        tableState={tableState}
        data={low.data?.items}
        total={low.data?.total}
        loading={low.isPending}
        isError={low.isError}
        errorMessage={t("loadFailed")}
        onRetry={() => void low.refetch()}
        enableSorting={false}
        getRowId={(row) => row.id}
        onRowClick={(row) => setRun(row.original.runId)}
        filters={
          <DataTableFacetedFilter
            columnId="source"
            options={(["feedback", "rule", "judge"] as const).map((value) => ({
              value,
              label: t(value),
            }))}
            selectionMode="single"
            showCounts={false}
            title={t("source")}
          />
        }
      />
      <AgentRunDetailSheet
        onSelectRun={setRun}
        runId={run}
        open={!!run}
        onOpenChange={(open) => {
          if (!open) setRun(null);
        }}
      />
    </div>
  );
}
