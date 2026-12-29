import type { ApiComponents } from "@tenson/api-client";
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
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useId } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { ServerDataTable } from "../../table/server-data-table";
import { AgentRunDetailSheet } from "../runs/run-detail-sheet";
import type { agentRunsTableSearch } from "../runs/run-search";
import { Review } from "./approval-review";

type Approval = ApiComponents["schemas"]["AgentApproval"];
const approvalLabel = (item: Approval) => `${item.toolName} (${item.interruptId})`;
const filters = ["pending", "expired", "all"] as const;
export function ApprovalInbox({
  controls,
}: {
  controls: ReturnType<typeof agentRunsTableSearch.createControls>;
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
        <Button
          size={null}
          variant={null}
          type="button"
          aria-label={t("openRequest", { name: approvalLabel(row.original) })}
          className="inline-block rounded-none border-0 text-left font-medium transition-none hover:underline focus-visible:[box-shadow:none]! focus-visible:[outline-style:auto] active:not-aria-[haspopup]:translate-y-0"
          onClick={() => review(row.original)}
        >
          {row.original.toolName}
        </Button>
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
      rowLabel: ({ original }) => approvalLabel(original),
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
                close={() => updateSearch({ interruptId: undefined })}
                openRun={() => updateSearch({ interruptId: undefined, runId: detail.data.runId })}
              />
            )}
          </SheetContent>
        </Sheet>
      )}
      <AgentRunDetailSheet
        onSelectRun={(id) => updateSearch({ runId: id })}
        open={!!runId}
        runId={runId ?? null}
        onOpenChange={(open) => {
          if (!open) updateSearch({ runId: undefined });
        }}
      />
    </>
  );
}
