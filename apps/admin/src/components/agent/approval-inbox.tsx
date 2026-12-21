import type { ApiComponents } from "@tenson/api-client";
import { REDACTED_VALUE } from "@tenson/shared";
import { createActionsColumn, type DataTableColumnDefList } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { FieldTitle } from "@tenson/ui/components/field";
import {
  SegmentedControl,
  SegmentedControlItem,
  SegmentedControlIndicator,
} from "@tenson/ui/components/segmented-control";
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
import { Textarea } from "@tenson/ui/components/textarea";
import { useEffect, useId, useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import type { agentRunsTableSearch } from "../../routes/_dashboard/agent/runs";
import { useAdminForm } from "../admin-form";
import { buildFieldDiffRows } from "../logs/audit-diff-sheet";
import { QueryErrorAlert } from "../query-error-alert";
import { ServerDataTable } from "../server-data-table";
import { AgentRunDetailSheet } from "./run-detail-sheet";

type Approval = ApiComponents["schemas"]["AgentApproval"];
type Decision = ApiComponents["schemas"]["AgentApprovalDecision"];
const filters = ["pending", "expired", "all"] as const;
export function ApprovalInbox({
  controls,
  impersonated,
}: {
  controls: ReturnType<typeof agentRunsTableSearch.createControls>;
  impersonated: boolean;
}) {
  const t = useTranslations("agent.runs.inbox");
  const runs = useTranslations("agent.runs");
  const format = useAdminDateTime();
  const labelId = useId();
  const { search, updateSearch, tableState } = controls;
  const { page, pageSize, interruptId, runId, approvalStatus = "pending" } = search;
  const list = $api.useQuery(
    "get",
    "/api/agents/approvals",
    {
      params: {
        query: { page, pageSize, status: approvalStatus === "all" ? undefined : approvalStatus },
      },
    },
    { refetchInterval: 30000 },
  );
  const detail = $api.useQuery(
    "get",
    "/api/agents/approvals/{interruptId}",
    { params: { path: { interruptId: interruptId ?? "" } } },
    { enabled: !!interruptId },
  );
  function review(row: Approval) {
    updateSearch({ interruptId: row.interruptId });
  }
  const columns: DataTableColumnDefList<Approval> = [
    {
      accessorKey: "toolName",
      header: t("tool"),
      enableSorting: false,
      cell: ({ row }) => (
        <button
          type="button"
          className="text-left font-medium hover:underline"
          onClick={() => review(row.original)}
        >
          {row.original.toolName}
        </button>
      ),
    },
    {
      accessorKey: "originalArgs",
      header: t("args"),
      enableSorting: false,
      cell: ({ row }) => (
        <code className="block max-w-xs truncate text-xs text-muted-foreground">
          {JSON.stringify(row.original.originalArgs)}
        </code>
      ),
    },
    {
      accessorKey: "status",
      header: t("status"),
      enableSorting: false,
      cell: ({ row }) => (
        <DictBadge variant={row.original.status === "pending" ? "warning" : "secondary"}>
          {t(row.original.status)}
        </DictBadge>
      ),
    },
    {
      accessorKey: "requestedAt",
      header: t("requested"),
      enableSorting: false,
      cell: ({ row }) => format(row.original.requestedAt),
    },
    {
      accessorKey: "expiresAt",
      header: t("expires"),
      enableSorting: false,
      cell: ({ row }) => (row.original.expiresAt ? format(row.original.expiresAt) : "—"),
    },
    createActionsColumn<Approval>({
      header: runs("colActions"),
      maxInline: 1,
      actions: [{ id: "review", label: t("review"), onSelect: (row) => review(row.original) }],
    }),
  ];
  return (
    <>
      <ServerDataTable
        columns={columns}
        data={list.data?.items}
        total={list.data?.total}
        tableState={tableState}
        getRowId={(item) => item.interruptId}
        preferenceKey="agent-approvals"
        loading={list.isPending}
        isError={list.isError}
        onRetry={() => void list.refetch()}
        errorMessage={t("loadFailed")}
        onRowClick={(row) => review(row.original)}
        filters={
          <>
            <FieldTitle id={labelId} className="sr-only">
              {t("status")}
            </FieldTitle>
            <SegmentedControl<(typeof filters)[number]>
              aria-labelledby={labelId}
              value={approvalStatus}
              size="sm"
              onValueChange={(next) => {
                if (next) updateSearch({ approvalStatus: next, page: 1 });
              }}
            >
              <SegmentedControlIndicator />
              {filters.map((status) => (
                <SegmentedControlItem key={status} value={status}>
                  {t(status)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </>
        }
      />
      {interruptId && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) updateSearch({ interruptId: undefined });
          }}
        >
          <SheetContent className="w-full sm:max-w-xl">
            <SheetHeader>
              <SheetTitle>{detail.data?.toolName ?? t("review")}</SheetTitle>
              <SheetDescription>{detail.data?.agentId ?? t("title")}</SheetDescription>
            </SheetHeader>
            {detail.isError ? (
              <SheetBody>
                <QueryErrorAlert message={t("loadFailed")} onRetry={() => void detail.refetch()} />
              </SheetBody>
            ) : detail.isPending || !detail.data ? (
              <SheetBody className="space-y-4">
                <Skeleton className="h-6 w-32" />
                <Skeleton className="h-40 w-full" />
              </SheetBody>
            ) : (
              <Review
                key={detail.data.interruptId}
                item={detail.data}
                impersonated={impersonated}
                close={() => updateSearch({ interruptId: undefined })}
                openRun={() => updateSearch({ interruptId: undefined, runId: detail.data.runId })}
              />
            )}
          </SheetContent>
        </Sheet>
      )}
      <AgentRunDetailSheet
        open={!!runId}
        runId={runId ?? null}
        onOpenChange={(open) => {
          if (!open) updateSearch({ runId: undefined });
        }}
      />
    </>
  );
}

function parseArguments(text: string) {
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}
function ArgumentChanges({ original, edited }: { original: unknown; edited: unknown }) {
  const t = useTranslations("agent.runs");
  if (!edited) return null;
  const changes = buildFieldDiffRows(original, edited).filter(
    (change) => change.kind !== "unchanged",
  );
  if (!changes.length) return null;
  return (
    <section className="space-y-2 rounded-lg border p-3 text-sm">
      <h3 className="font-medium">{t("argsDiffTitle")}</h3>
      {changes.map((change) => (
        <div key={change.key} className="grid gap-1 font-mono text-xs break-all">
          <span>{change.key}</span>
          <del className="text-muted-foreground">{change.before}</del>
          <ins>{change.after}</ins>
        </div>
      ))}
    </section>
  );
}

function Review({
  item,
  impersonated,
  close,
  openRun,
}: {
  item: Approval;
  impersonated: boolean;
  close: () => void;
  openRun: () => void;
}) {
  const t = useTranslations("agent.runs.inbox");
  const action = useApiAction();
  const errorId = useId();
  const [now, setNow] = useState<number>();
  const [invalid, setInvalid] = useState<"invalid" | "masked">();
  const pending = item.status === "pending";
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    if (!pending || !item.expiresAt) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [pending, item.expiresAt]);
  const minutes =
    item.expiresAt && now !== undefined
      ? Math.ceil((Date.parse(item.expiresAt) - now) / 60000)
      : undefined;
  const expired =
    item.status === "expired" ||
    (item.status === "pending" && minutes !== undefined && minutes <= 0);
  const disabled = impersonated || expired || action.pending || !pending || now === undefined;
  const original = JSON.stringify(item.originalArgs, null, 2);
  const form = useAdminForm({
    defaultValues: { args: original, reason: "", decision: "approve" as Decision["decision"] },
    onSubmit: async ({ value }) => {
      if (disabled) return;
      const body: Decision = { decision: value.decision, reason: value.reason.trim() || undefined };
      // Unchanged redacted arguments must never replace the original tool input.
      if (value.decision === "approve" && value.args !== original) {
        const edited = parseArguments(value.args);
        if (!edited) {
          setInvalid("invalid");
          return;
        }
        const json = JSON.stringify(edited);
        if (
          [REDACTED_VALUE, "****", "[MAX_DEPTH]"].some(
            (marker) => original.includes(marker) && json.includes(marker),
          )
        ) {
          setInvalid("masked");
          return;
        }
        body.editedArgs = edited;
      }
      await action.run(
        (api) =>
          api.POST("/api/agents/approvals/{interruptId}/decide", {
            params: { path: { interruptId: item.interruptId } },
            body,
          }),
        {
          fallbackError: t("failed"),
          successMessage: t("success"),
          invalidateKeys: [...INVALIDATE_SCOPES.agentApprovals, ...INVALIDATE_SCOPES.agentRuns],
          onSuccess: close,
        },
      );
    },
  });
  function decide(decision: Decision["decision"]) {
    form.setFieldValue("decision", decision);
    void form.handleSubmit();
  }
  return (
    <>
      <SheetBody className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <DictBadge variant={pending && !expired ? "warning" : "secondary"}>
            {expired
              ? t("expired")
              : pending && minutes
                ? t("remaining", { minutes })
                : t(item.status)}
          </DictBadge>
          <Button type="button" variant="link" onClick={openRun}>
            {t("run")}
          </Button>
        </div>
        {impersonated && (
          <output className="block text-sm text-muted-foreground">{t("readonly")}</output>
        )}
        <form.AppField name="args">
          {(field) => (
            <field.Control label={t("args")}>
              {(attrs) => (
                <Textarea
                  {...attrs}
                  aria-invalid={invalid ? true : undefined}
                  aria-describedby={invalid ? errorId : attrs["aria-describedby"]}
                  data-invalid={invalid ? "true" : undefined}
                  className="font-mono text-xs"
                  rows={10}
                  spellCheck={false}
                  value={field.state.value}
                  readOnly={disabled}
                  onChange={(e) => {
                    field.handleChange(e.target.value);
                    setInvalid(undefined);
                  }}
                />
              )}
            </field.Control>
          )}
        </form.AppField>
        {invalid && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {t(invalid)}
          </p>
        )}
        <form.Subscribe selector={(state) => state.values.args}>
          {(args) => (
            <ArgumentChanges
              original={item.originalArgs}
              edited={
                pending ? (args === original ? undefined : parseArguments(args)) : item.editedArgs
              }
            />
          )}
        </form.Subscribe>
        {pending && !expired ? (
          <form.AppField name="reason">
            {(field) => (
              <field.Textarea label={t("reason")} rows={3} maxLength={200} disabled={disabled} />
            )}
          </form.AppField>
        ) : item.approverName || item.decisionReason ? (
          <p className="text-sm text-muted-foreground">
            {[item.approverName, item.decisionReason].filter(Boolean).join(" · ")}
          </p>
        ) : null}
      </SheetBody>
      {pending && (
        <SheetFooter className="flex-row justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => decide("reject")}
          >
            {t("reject")}
          </Button>
          <Button type="button" disabled={disabled} onClick={() => decide("approve")}>
            {t("approve")}
          </Button>
        </SheetFooter>
      )}
    </>
  );
}
