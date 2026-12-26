import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import { QueueMonitor, queueSearch } from "../../../components/monitor/queue-monitor";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/monitor/queues")({
  validateSearch: queueSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_QUEUE_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "queues.title") }],
  }),
  component: QueuesPage,
});

function QueuesPage() {
  const navigate = useNavigate({ from: Route.fullPath });
  const rawSearch = Route.useSearch();
  return (
    <QueueMonitor
      rawSearch={rawSearch}
      onNavigate={(update, replace) => void navigate({ search: update, replace })}
    />
  );
}
