import { definePermissionModule, PERMISSION_TYPES } from "./registry";

const AGENT_PERMISSIONS = {
  AGENT: "agent",
  AGENT_CHAT: "agent:chat",
} as const;

export const agentPermissionModule = definePermissionModule({
  id: "agent",
  permissions: AGENT_PERMISSIONS,
  entries: [
    {
      code: AGENT_PERMISSIONS.AGENT,
      parentCode: null,
      type: PERMISSION_TYPES.DIR,
      routeKey: "/agent",
      icon: "sparkles",
      sortOrder: 15,
    },
    {
      code: AGENT_PERMISSIONS.AGENT_CHAT,
      parentCode: AGENT_PERMISSIONS.AGENT,
      type: PERMISSION_TYPES.MENU,
      routeKey: "/agent/chat",
      icon: "sparkles",
      sortOrder: 10,
      menuKeywordKey: "kwAgentChat",
    },
  ],
  auditModules: [{ value: "agent:" }],
});
