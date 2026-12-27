import { createFileRoute, redirect } from "@tanstack/react-router";
import { JOB_LOG_STATUS_VALUES, JOB_TRIGGER_TYPE_VALUES, PERMISSIONS } from "@tenson/shared";

import { evaluatePermissionGuard } from "../../../lib/auth/authz";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table/table-search";

const jobLogsRedirectSearch = defineTableSearch({
  sortBy: [] as const,
  columnFilters: ["jobId", "status", "triggerType"],
  filters: {
    keyword: stringFilter,
    logId: positiveIntFilter,
    jobId: positiveIntFilter,
    handlerKey: stringFilter,
    status: enumFilter(JOB_LOG_STATUS_VALUES),
    triggerType: enumFilter(JOB_TRIGGER_TYPE_VALUES),
    startedFrom: isoDateFilter,
    startedTo: isoDateFilter,
    startedBefore: isoDateFilter,
  },
});

export const Route = createFileRoute("/_dashboard/monitor/job-logs")({
  validateSearch: jobLogsRedirectSearch.validateSearch,
  beforeLoad: ({ context, search }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.MONITOR_JOB_LOG_LIST);
    if (!decision.allowed) {
      redirect({ throw: true, to: decision.redirectTo });
    }
    redirect({
      throw: true,
      to: "/monitor/jobs",
      search: {
        ...search,
        tab: "logs",
      },
      replace: true,
    });
  },
  component: () => null,
});
