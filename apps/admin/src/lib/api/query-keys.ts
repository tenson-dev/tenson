import type { QueryClient } from "@tanstack/react-query";
import type { ApiPaths } from "@tenson/api-client";

export type ApiGetPath = {
  [P in keyof ApiPaths]: ApiPaths[P] extends { get: unknown } ? P : never;
}[keyof ApiPaths];

export type ApiQueryKey = readonly ["get", ApiGetPath, ...(readonly unknown[])];
export type AppQueryKey = ApiQueryKey | readonly ["authz"];

export const NOTICE_INBOX_QUERY_KEY = ["get", "/api/notices/inbox"] as const satisfies ApiQueryKey;
export const NOTICE_INBOX_DETAIL_QUERY_KEY = [
  "get",
  "/api/notices/inbox/{id}",
] as const satisfies ApiQueryKey;
const configValues = [
  ["get", "/api/configs"],
  ["get", "/api/configs/by-key/{key}"],
] as const satisfies readonly ApiQueryKey[];
const agentSettings = [
  ["get", "/api/agents/knowledge/options"],
  ["get", "/api/agents/settings"],
  ["get", "/api/agents/{agentId}/capabilities"],
] as const satisfies readonly ApiQueryKey[];
const files = [
  ["get", "/api/agents/knowledge/{id}/candidates"],
  ["get", "/api/files"],
  ["get", "/api/files/{id}"],
  ["get", "/api/attachment-examples/{field}/candidates"],
  ["get", "/api/agents/{agentId}/threads/{threadId}/attachments/candidates"],
] as const satisfies readonly ApiQueryKey[];
const noticeLists = [
  ["get", "/api/notices"],
  ["get", "/api/notices/{id}"],
  ["get", "/api/notices/{id}/readers"],
  NOTICE_INBOX_QUERY_KEY,
] as const satisfies readonly ApiQueryKey[];

export const AUTHZ_QUERY_KEY = ["authz"] as const satisfies AppQueryKey;
export const DICT_LOOKUP_QUERY_KEY = [
  "get",
  "/api/dictionaries/by-code/{code}",
] as const satisfies AppQueryKey;

/**
 * Single source of truth for OpenAPI-typed TanStack Query invalidation scopes.
 * Every GET path is checked against `@tenson/api-client`'s generated `ApiPaths`, and
 * cross-resource dependencies (e.g. User writes affecting Role counts and Online Sessions) are
 * maintained here instead of duplicated across routes and dialogs.
 */
export const INVALIDATE_SCOPES = {
  agentCapabilities: [["get", "/api/agents/{agentId}/capabilities"]],
  agentThreads: [["get", "/api/agents/{agentId}/threads"]],
  knowledge: [
    ["get", "/api/agents/definitions"],
    ["get", "/api/agents/definitions/options"],
    ["get", "/api/agents/knowledge"],
    ["get", "/api/agents/knowledge/{id}/documents"],
    ["get", "/api/agents/knowledge/{id}/documents/{documentId}/chunks"],
    ...files,
  ],
  agentSandbox: [
    ["get", "/api/agents/skills/runtime"],
    ["get", "/api/agents/settings/sandbox"],
    ["get", "/api/agents/definitions/options"],
  ],
  agentObservability: [["get", "/api/agents/settings/observability"]],
  agentDefinitions: [
    ["get", "/api/agents/definitions/{slug}/versions"],
    ["get", "/api/agents/definitions/{slug}/diff"],
    ["get", "/api/agents/{agentId}/prompts"],
    ["get", "/api/agent/automations/options"],
    ["get", "/api/agents/evaluations/datasets"],
    ["get", "/api/agents/definitions/options"],
    ["get", "/api/agents/definitions"],
    ["get", "/api/agents/knowledge"],
    ["get", "/api/agents/available"],
    ["get", "/api/agents/{agentId}/skills"],
    ["get", "/api/agents/{agentId}/capabilities"],
    ["get", "/api/agents/skills/options"],
    ["get", "/api/agents/mcp-servers/options"],
    ["get", "/api/agents/skills"],
    ["get", "/api/agents/skills/{slug}"],
    ["get", "/api/agents/mcp-servers"],
    ["get", "/api/agents/mcp-servers/{slug}"],
  ],
  agentModels: [
    ["get", "/api/agents/evaluations/datasets"],
    ["get", "/api/agents/knowledge"],
    ["get", "/api/agents/knowledge/options"],
    ["get", "/api/agents/definitions/options"],
    ["get", "/api/agents/settings/scenes"],
    ["get", "/api/agents/models"],
    ["get", "/api/agents/{agentId}/capabilities"],
  ],
  agentSkills: [
    ["get", "/api/agents/skills"],
    ["get", "/api/agents/skills/{slug}"],
    ["get", "/api/agents/{agentId}/skills"],
    ["get", "/api/agents/definitions"],
    ["get", "/api/agents/definitions/options"],
  ],
  agentMcpServers: [
    ["get", "/api/me/mcp-authorizations"],
    ["get", "/api/agents/{agentId}/prompts"],
    ["get", "/api/agents/{agentId}/capabilities"],
    ["get", "/api/agents/mcp-servers"],
    ["get", "/api/agents/mcp-servers/{slug}"],
    ["get", "/api/agents/definitions"],
    ["get", "/api/agents/definitions/options"],
  ],
  evaluations: [
    ["get", "/api/agents/evaluations/datasets"],
    ["get", "/api/agents/evaluations/datasets/{id}/runs"],
  ],
  agentAutomations: [
    ["get", "/api/agent/automations/{id}/grants"],
    ["get", "/api/agent/automations"],
    ["get", "/api/agent/automations/{id}"],
    ["get", "/api/agent/automations/{id}/runs"],
    ["get", "/api/agent/runs"],
    ["get", "/api/agent/runs/{runId}"],
  ],
  agentRuns: [
    ["get", "/api/agent/runs"],
    ["get", "/api/agent/runs/{runId}"],
  ],
  agentApprovals: [
    ["get", "/api/agent/approvals/pending-mine"],
    ["get", "/api/agents/approvals"],
    ["get", "/api/agents/approvals/{interruptId}"],
  ],
  memories: [["get", "/api/agents/memories"]],
  apiKeys: [
    ["get", "/api/me/api-keys"],
    ["get", "/api/users/{id}/api-keys"],
    ["get", "/api/authz/diagnosis"],
  ],
  identities: [["get", "/api/me/identities"]],
  userImportHistory: [["get", "/api/users/import/jobs"]],
  users: [
    ["get", "/api/agent/automations/options"],
    ["get", "/api/users"],
    AUTHZ_QUERY_KEY,
    ["get", "/api/roles"],
    ["get", "/api/monitor/online"],
    ["get", "/api/roles/options"],
    ["get", "/api/departments"],
    ["get", "/api/authz/diagnosis"],
  ],
  departments: [
    ["get", "/api/agent/automations/options"],
    ["get", "/api/agents/knowledge/options"],
    ["get", "/api/departments"],
    AUTHZ_QUERY_KEY,
    ["get", "/api/users"],
    ["get", "/api/roles"],
    ["get", "/api/monitor/online"],
    ["get", "/api/roles/options"],
    ["get", "/api/authz/diagnosis"],
  ],
  roles: [
    ["get", "/api/agent/automations/options"],
    ["get", "/api/agents/knowledge/options"],
    ["get", "/api/agents/definitions/options"],
    ["get", "/api/roles"],
    ["get", "/api/roles/options"],
    AUTHZ_QUERY_KEY,
    ["get", "/api/users"],
    ["get", "/api/departments"],
    ["get", "/api/authz/diagnosis"],
  ],
  dictionaryLookup: [DICT_LOOKUP_QUERY_KEY],
  dictionaryTypes: [["get", "/api/dictionaries"], DICT_LOOKUP_QUERY_KEY],
  dictionaryItems: [
    ["get", "/api/dictionaries"],
    ["get", "/api/dictionaries/{typeId}/items"],
    DICT_LOOKUP_QUERY_KEY,
  ],
  // Raw System Config writes can change overrides in either registry.
  configs: [
    ...configValues,
    ["get", "/api/settings"],
    ...agentSettings,
    ["get", "/api/metering/enforcement-mode"],
  ],
  systemSettings: [...configValues, ["get", "/api/settings"]],
  agentSettings: [...configValues, ...agentSettings],
  noticeLists,
  notifications: [
    ["get", "/api/notifications"],
    ["get", "/api/notifications/{id}"],
  ],
  notices: [...noticeLists, NOTICE_INBOX_DETAIL_QUERY_KEY],
  files,
  attachmentExamples: [["get", "/api/attachment-examples/{recordNo}"], ...files],
  exports: [["get", "/api/exports"]],
  jobs: [
    ["get", "/api/monitor/jobs"],
    ["get", "/api/monitor/jobs/options"],
    ["get", "/api/monitor/job-logs"],
  ],
  diagnostics: [
    ["get", "/api/monitor/diagnostics/health"],
    ["get", "/api/monitor/diagnostics/storage-inspections"],
    ["get", "/api/monitor/diagnostics/storage-inspections/{id}"],
  ],
  queues: [
    ["get", "/api/monitor/queues"],
    ["get", "/api/monitor/queues/{queueName}/jobs"],
  ],
  notificationDeliveries: [["get", "/api/monitor/notifications/deliveries"]],
  jobLogs: [["get", "/api/monitor/job-logs"]],
  online: [["get", "/api/monitor/online"]],
  // Dictionary lookups keep the labels for all Locales and project them in the consumer.
  locale: [
    ["get", "/api/me/notification-preferences"],
    ["get", "/api/agent/automations/cron-preview"],
    ["get", "/api/agents/evaluations/overview"],
    ["get", "/api/agents/evaluations/low-scores"],
    ["get", "/api/webhooks/events"],
    ["get", "/api/permissions"],
    ...files,
    ["get", "/api/dictionaries"],
    ["get", "/api/monitor/jobs"],
    ["get", "/api/monitor/notifications/deliveries"],
    ["get", "/api/monitor/jobs/handlers"],
    ["get", "/api/monitor/jobs/cron-preview"],
    ["get", "/api/monitor/cache/overview"],
  ],
  notificationPreferences: [["get", "/api/me/notification-preferences"]],
  meProfile: [
    ["get", "/api/me"],
    ["get", "/api/users"],
  ],
  meSessions: [
    ["get", "/api/me/sessions"],
    ["get", "/api/monitor/online"],
  ],
  meMfa: [["get", "/api/me/mfa"]],
  cache: [
    ["get", "/api/monitor/cache/overview"],
    ["get", "/api/monitor/cache/keys"],
    ["get", "/api/monitor/cache/value"],
  ],
  metering: [
    ["get", "/api/metering/quotas"],
    ["get", "/api/metering/enforcement-mode"],
  ],
  webhooks: [
    ["get", "/api/webhooks"],
    ["get", "/api/webhooks/deliveries"],
  ],
} as const satisfies Record<string, readonly AppQueryKey[]>;

export function invalidateQueryScope(
  queryClient: QueryClient,
  keys: readonly AppQueryKey[],
): Promise<void[]> {
  return Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export async function restartQueryScope(queryClient: QueryClient, keys: readonly AppQueryKey[]) {
  // Invalidation alone reuses a pending first fetch, even if it started before the change.
  await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey })));
  await invalidateQueryScope(queryClient, keys);
}

export function invalidateLocalizedQueries(queryClient: QueryClient) {
  return restartQueryScope(queryClient, INVALIDATE_SCOPES.locale);
}
