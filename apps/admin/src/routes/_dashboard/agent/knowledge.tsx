import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import { KnowledgeConsole } from "../../../components/agent/knowledge/knowledge-console";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/agent/knowledge")({
  validateSearch: (search: Record<string, unknown>): { recordNo?: string } =>
    typeof search.recordNo === "string" && /^\d+$/.test(search.recordNo)
      ? { recordNo: search.recordNo }
      : {},
  beforeLoad: requirePermission(PERMISSIONS.AGENT_KNOWLEDGE_LIST),
  staticData: { breadcrumb: "agent.knowledge.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.knowledge.title") }],
  }),
  component: KnowledgePage,
});
function KnowledgePage() {
  const { session } = Route.useRouteContext();
  const { recordNo } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <KnowledgeConsole
      impersonated={session.impersonatedBy !== null}
      recordNo={recordNo}
      onOpen={(next) => void navigate({ search: { recordNo: next } })}
    />
  );
}
