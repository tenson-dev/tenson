import {
  booleanStringFilter,
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table/table-search";

export const AGENT_RUN_STATUSES = [
  "running",
  "interrupted",
  "completed",
  "failed",
  "aborted",
] as const;

export const agentRunsTableSearch = defineTableSearch({
  sortBy: ["startedAt", "finishedAt", "status"] as const,
  defaultSortBy: "startedAt",
  columnFilters: ["status", "hasInterrupts", "source"],
  filters: {
    view: enumFilter(["quality", "datasets", "approvals"] as const),
    approvalStatus: enumFilter(["pending", "expired", "all"] as const),
    interruptId: stringFilter,
    runId: stringFilter,
    agentId: stringFilter,
    modelId: stringFilter,
    source: enumFilter(["feedback", "rule", "judge"] as const),
    keyword: stringFilter,
    status: enumFilter(AGENT_RUN_STATUSES),
    hasInterrupts: booleanStringFilter,
    startAt: isoDateFilter,
    endAt: isoDateFilter,
    endBefore: isoDateFilter,
  },
});

export type AgentRunsSearch = ReturnType<typeof agentRunsTableSearch.validateSearch>;
