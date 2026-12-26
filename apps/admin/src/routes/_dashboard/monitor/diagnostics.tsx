import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import { Diagnostics, inspectionSearch } from "../../../components/monitor/diagnostics";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/monitor/diagnostics")({
  validateSearch: inspectionSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "diagnostics.title") }],
  }),
  component: DiagnosticsPage,
});

function DiagnosticsPage() {
  const navigate = useNavigate({ from: Route.fullPath });
  const controls = inspectionSearch.createControls(
    Route.useSearch(),
    (update, replace) => void navigate({ search: update, replace }),
  );
  return <Diagnostics controls={controls} />;
}
