import { createFileRoute, useNavigate } from "@tanstack/react-router";

import {
  NotificationHistory,
  notificationHistorySearch,
} from "../../components/notifications/notification-history";
import { getAdminDocumentTitle } from "../../i18n/document-title";

export const Route = createFileRoute("/_dashboard/notifications")({
  validateSearch: notificationHistorySearch.validateSearch,
  staticData: { breadcrumb: "notification.history" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "notification.history") }],
  }),
  component: NotificationHistoryPage,
});

function NotificationHistoryPage() {
  const readOnly = !!Route.useRouteContext().session.impersonatedBy;
  const navigate = useNavigate({ from: Route.fullPath });
  const controls = notificationHistorySearch.createControls(
    Route.useSearch(),
    (update, replace) => {
      void navigate({ search: update, replace });
    },
  );
  return <NotificationHistory {...controls} readOnly={readOnly} />;
}
