import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import {
  NotificationDeliveries,
  deliverySearch,
} from "../../../components/monitor/notification-deliveries";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/monitor/notifications")({
  validateSearch: deliverySearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_NOTIFICATION_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "notificationDeliveries.title") }],
  }),
  component: DeliveriesPage,
});

function DeliveriesPage() {
  const navigate = useNavigate({ from: Route.fullPath });
  const controls = deliverySearch.createControls(
    Route.useSearch(),
    (update, replace) => void navigate({ search: update, replace }),
  );
  return <NotificationDeliveries {...controls} />;
}
