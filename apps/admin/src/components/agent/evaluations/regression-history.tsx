import type { ApiComponents } from "@tenson/api-client";
import {
  createActionsColumn,
  DataTableContent,
  DataTablePagination,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { Checkbox } from "@tenson/ui/components/checkbox";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { useAdminFormat } from "../../../lib/i18n/format";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { AdminDataTable } from "../../table/admin-data-table";
import { EvaluationVersion } from "./evaluation-version";

type Run = ApiComponents["schemas"]["EvaluationRun"];
type Item = ApiComponents["schemas"]["EvaluationRunItem"];
type Diff = ApiComponents["schemas"]["EvaluationComparison"]["items"][number];
const empty: Run[] = [];
function useScores() {
  const { formatNumber } = useAdminFormat();
  return (value: number | null, delta = false, percent = false) =>
    value === null
      ? "—"
      : formatNumber(value, {
          style: percent ? "percent" : "decimal",
          maximumFractionDigits: 2,
          signDisplay: delta ? "exceptZero" : "auto",
        });
}

function CaseResult({ item }: { item: Item | null }) {
  const t = useTranslations("agent.evaluations");
  const score = useScores();
  if (!item) return <>—</>;
  return (
    <div className="grid max-w-sm gap-1 break-words whitespace-normal">
      <span className="text-xs text-muted-foreground">
        {t("rule")} {score(item.ruleScore)} · {t("judge")} {score(item.judgeScore)}
      </span>
      {item.status === "failed" && (
        <span className="text-destructive">
          {t(item.errorMessage === "judge" ? "judgeFailed" : "inferenceFailed")}
        </span>
      )}
      <span className="line-clamp-4 whitespace-pre-wrap" title={item.actualOutput ?? undefined}>
        {item.actualOutput}
      </span>
    </div>
  );
}

function RunItems({ runId }: { runId: string }) {
  const t = useTranslations("agent.evaluations");
  const query = $api.useQuery("get", "/api/agents/evaluations/runs/{runId}", {
    params: { path: { runId } },
  });
  const { formatNumber } = useAdminFormat();
  if (query.isError)
    return <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />;
  if (!query.data) return null;
  const failure = query.data.errorMessage;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
        {query.data.agentSlug} <EvaluationVersion run={query.data} />
      </div>
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {t(
            failure === "cases"
              ? "partial"
              : failure === "access" || failure === "queue"
                ? failure
                : "execution",
          )}
        </p>
      )}
      <AdminDataTable<Item>
        preferenceKey="evaluation-results"
        data={query.data.items}
        getRowId={(row) => row.id}
        columns={[
          { accessorKey: "caseName", header: t("caseName") },
          {
            accessorKey: "prompt",
            header: t("prompt"),
            cell: ({ row }) => (
              <div className="max-w-sm break-words whitespace-pre-wrap">{row.original.prompt}</div>
            ),
          },
          {
            accessorKey: "actualOutput",
            header: t("answer"),
            cell: ({ row }) => <CaseResult item={row.original} />,
          },
          {
            accessorKey: "latencyMs",
            header: t("latency"),
            cell: ({ row }) =>
              row.original.latencyMs === null
                ? "—"
                : formatNumber(row.original.latencyMs, { style: "unit", unit: "millisecond" }),
          },
        ]}
      >
        <DataTableContent />
        <DataTablePagination />
      </AdminDataTable>
    </>
  );
}

function Comparison({ baseRunId, targetRunId }: { baseRunId: string; targetRunId: string }) {
  const t = useTranslations("agent.evaluations");
  const score = useScores();
  const date = useAdminDateTime();
  const query = $api.useQuery("get", "/api/agents/evaluations/runs/compare", {
    params: { query: { baseRunId, targetRunId } },
  });
  if (query.isError)
    return <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />;
  if (!query.data) return null;
  const { base, target, deltas, items } = query.data;
  const heading = (label: string, run: Run) => (
    <div className="grid gap-1">
      <span className="flex flex-wrap items-center gap-2">
        {label} · {run.agentSlug} <EvaluationVersion run={run} /> {run.modelName}
      </span>
      <span className="text-xs font-normal">{date(run.createdAt)}</span>
    </div>
  );
  const delta = (value: number | null) => (
    <DictBadge
      variant={value === null || value === 0 ? "secondary" : value > 0 ? "success" : "destructive"}
    >
      {score(value, true)}
    </DictBadge>
  );
  return (
    <>
      <dl className="grid gap-3 rounded-xl border p-4 sm:grid-cols-3">
        {(
          [
            ["passChange", "passRate", deltas.passRate === null ? null : deltas.passRate * 100],
            ["ruleChange", "avgRuleScore", deltas.avgRuleScore],
            ["judgeChange", "avgJudgeScore", deltas.avgJudgeScore],
          ] as const
        ).map(([label, key, value]) => (
          <div key={label} className="space-y-1">
            <dt className="text-xs text-muted-foreground">{t(label)}</dt>
            <dd className="flex flex-wrap items-baseline gap-3 tabular-nums">
              <span className="text-lg font-semibold">{score(value, true)}</span>
              <span className="text-xs text-muted-foreground">
                {score(base[key], false, key === "passRate")} →{" "}
                {score(target[key], false, key === "passRate")}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <AdminDataTable<Diff>
        preferenceKey="evaluation-diffs"
        data={items}
        getRowId={(row) => row.caseId}
        columns={[
          {
            id: "case",
            header: t("caseName"),
            cell: ({ row }) => (
              <div className="grid gap-1">
                {row.original.target?.caseName ?? row.original.base?.caseName}
                {(!row.original.base || !row.original.target) && (
                  <span className="text-xs">{t(row.original.base ? "removed" : "added")}</span>
                )}
              </div>
            ),
          },
          {
            id: "base",
            header: () => heading(t("base"), base),
            cell: ({ row }) => <CaseResult item={row.original.base} />,
          },
          {
            id: "target",
            header: () => heading(t("target"), target),
            cell: ({ row }) => <CaseResult item={row.original.target} />,
          },
          {
            accessorKey: "ruleDelta",
            header: t("ruleDelta"),
            cell: ({ row }) => delta(row.original.ruleDelta),
          },
          {
            accessorKey: "judgeDelta",
            header: t("judgeDelta"),
            cell: ({ row }) => delta(row.original.judgeDelta),
          },
        ]}
      >
        <DataTableContent />
        <DataTablePagination />
      </AdminDataTable>
    </>
  );
}

export function RegressionHistory({ id }: { id: string }) {
  const t = useTranslations("agent.evaluations");
  const common = useTranslations("system.common");
  const date = useAdminDateTime();
  const score = useScores();
  const [selection, setSelection] = useState<string[]>([]);
  const [result, setResult] = useState<string>();
  const history = $api.useQuery(
    "get",
    "/api/agents/evaluations/datasets/{id}/runs",
    { params: { path: { id } } },
    {
      refetchInterval: (query) => (query.state.data?.some((run) => !run.finishedAt) ? 1500 : false),
    },
  );
  const columns: DataTableColumnDefList<Run> = [
    {
      id: "compare",
      header: t("compare"),
      cell: ({ row }) => {
        const item = row.original;
        if (!item.finishedAt || !item.completedCases) return "—";
        const index = selection.indexOf(item.id);
        const inputId = `compare-${item.id}`;
        return (
          <label className="flex items-center gap-2" htmlFor={inputId}>
            <Checkbox
              id={inputId}
              checked={index >= 0}
              disabled={index < 0 && selection.length === 2}
              onCheckedChange={(checked) =>
                setSelection((current) =>
                  checked ? [...current, item.id] : current.filter((key) => key !== item.id),
                )
              }
            />
            <span className={index < 0 ? "sr-only" : "text-xs"}>
              {index < 0
                ? `${t("choose", { date: date(item.createdAt) })} (#${item.id})`
                : t(index === 0 ? "base" : "target")}
            </span>
          </label>
        );
      },
    },
    {
      accessorKey: "createdAt",
      header: t("date"),
      cell: ({ row }) => date(row.original.createdAt),
    },
    {
      accessorKey: "agentSlug",
      header: t("agent"),
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2">
          {row.original.agentSlug} <EvaluationVersion run={row.original} />
        </span>
      ),
    },
    {
      accessorKey: "modelName",
      header: t("model"),
      cell: ({ row }) => row.original.modelName || row.original.modelId || t("defaultModel"),
    },
    {
      accessorKey: "status",
      header: common("status"),
      cell: ({ row }) => (
        <DictBadge
          variant={
            row.original.status === "failed"
              ? "destructive"
              : row.original.status === "completed"
                ? "success"
                : "secondary"
          }
        >
          {t(row.original.status)}
        </DictBadge>
      ),
    },
    {
      accessorKey: "completedCases",
      header: t("progress"),
      cell: ({ row }) =>
        t("progressCount", { done: row.original.completedCases, total: row.original.totalCases }),
    },
    {
      accessorKey: "passRate",
      header: t("passRate"),
      cell: ({ row }) => score(row.original.passRate, false, true),
    },
    {
      accessorKey: "avgRuleScore",
      header: t("ruleAvg"),
      cell: ({ row }) => score(row.original.avgRuleScore),
    },
    {
      accessorKey: "avgJudgeScore",
      header: t("judgeAvg"),
      cell: ({ row }) => score(row.original.avgJudgeScore),
    },
    createActionsColumn<Run>({
      rowLabel: ({ original }) => `${original.agentSlug} (#${original.id})`,
      header: common("actions"),
      maxInline: 1,
      actions: (row) => [
        {
          id: "results",
          label: t("results"),
          hidden: !row.original.finishedAt,
          onSelect: (item) => setResult(item.original.id),
        },
      ],
    }),
  ];
  if (result)
    return (
      <>
        <Button variant="outline" size="sm" onClick={() => setResult(undefined)}>
          {t("history")}
        </Button>
        {result === "compare" ? (
          <Comparison baseRunId={selection[0]!} targetRunId={selection[1]!} />
        ) : (
          <RunItems runId={result} />
        )}
      </>
    );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-muted-foreground">{t("selectTwo")}</span>
        <Button
          size="sm"
          variant="outline"
          disabled={selection.length !== 2}
          onClick={() => setResult("compare")}
        >
          {t("compare")}
        </Button>
      </div>
      {history.isError && (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void history.refetch()} />
      )}
      <AdminDataTable
        preferenceKey="evaluation-history"
        columns={columns}
        data={history.data ?? empty}
        loading={history.isPending}
        getRowId={(row) => row.id}
      >
        <DataTableContent />
        <DataTablePagination />
      </AdminDataTable>
    </>
  );
}
