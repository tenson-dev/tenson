import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { z } from "zod";

import { AgentWorkspace } from "../../../components/agent/chat/workspace";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/agent/chat")({
  validateSearch: z.object({
    agentId: z
      .string()
      .max(64)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .optional(),
    threadId: z
      .string()
      .regex(/^[\w.-]{1,128}$/)
      .optional(),
  }),
  beforeLoad: requirePermission(PERMISSIONS.AGENT_CHAT),
  staticData: { breadcrumb: "agent.workspace.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.workspace.title") }],
  }),
  component: AgentChatPage,
});

function AgentChatPage() {
  const { session } = Route.useRouteContext();
  const { agentId, threadId } = Route.useSearch();
  return (
    <AgentWorkspace
      key={JSON.stringify([agentId, threadId])}
      agentId={agentId}
      threadId={threadId}
      impersonated={session.impersonatedBy !== null}
    />
  );
}
