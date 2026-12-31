import type { RouteConfig } from "@hono/zod-openapi";

import { createOpenAPIApp, OPENAPI_DOCUMENT_CONFIG } from "./lib/http/openapi";
import type { ApiRuntime } from "./lib/runtime/api";
import { type ExcelModules, productionExcel } from "./lib/runtime/excel-modules";
import type { CaptchaConfig } from "./middlewares/captcha";
import { approvalRouteContracts, createApprovalRoute } from "./modules/agent/approvals/route";
import {
  agentAttachmentRouteContracts,
  createAgentAttachmentRoute,
} from "./modules/agent/attachments/route";
import { automationRouteContracts, createAutomationRoute } from "./modules/agent/automations/route";
import type { AgentConfig } from "./modules/agent/chat/runtime";
import { createDefinitionRoute, definitionRouteContracts } from "./modules/agent/definitions/route";
import { createEvaluationRoute, evaluationRouteContracts } from "./modules/agent/evaluations/route";
import { createKnowledgeRoute, knowledgeRouteContracts } from "./modules/agent/knowledge/route";
import { createMcpServerRoute, mcpServerRouteContracts } from "./modules/agent/mcp/route";
import { agentModelRouteContracts, createAgentModelRoute } from "./modules/agent/models/route";
import type { ObservabilityOptions } from "./modules/agent/observability/config";
import {
  createObservabilityRoute,
  observabilityRouteContracts,
} from "./modules/agent/observability/route";
import { agentRouteContracts, createAgentRoute } from "./modules/agent/route";
import { agentRunsRouteContracts, createAgentRunsRoute } from "./modules/agent/runs/route";
import { sandboxRouteContracts, createSandboxRoute } from "./modules/agent/sandbox/route";
import {
  agentSettingsRouteContracts,
  createAgentSettingsRoute,
} from "./modules/agent/settings/route";
import { createSkillRoute, skillRouteContracts } from "./modules/agent/skills/route";
import type { SkillSourceOptions } from "./modules/agent/skills/source";
import { apiKeyRouteContracts, createApiKeyRoute } from "./modules/api-keys/route";
import {
  attachmentExampleRouteContracts,
  createAttachmentExampleRoute,
} from "./modules/attachment-examples/route";
import {
  createAuthConfigRoute,
  authConfigRouteContracts,
  type PublicCaptchaConfig,
} from "./modules/auth-config/route";
import { createAuthzRoute, authzRouteContracts } from "./modules/authz/route";
import { createConfigsRoute, configsRouteContracts } from "./modules/configs/route";
import { createDashboardRoute, dashboardRouteContracts } from "./modules/dashboard/route";
import { createDepartmentsRoute, departmentsRouteContracts } from "./modules/departments/route";
import { createDictionariesRoute, dictionariesRouteContracts } from "./modules/dictionaries/route";
import { createEventsRoute, eventsRouteContracts } from "./modules/events/route";
import {
  createHealthRoute,
  healthRouteContracts,
  type HealthRouteDeps,
} from "./modules/health/route";
import { createJobsRoute, jobsRouteContracts } from "./modules/jobs/route";
import { createLogsRoute, logsRouteContracts } from "./modules/logs/route";
import { createMeRoute, meRouteContracts } from "./modules/me/route";
import { createMeteringRoute, meteringRouteContracts } from "./modules/metering/route";
import { createCacheMonitorRoute, cacheMonitorRouteContracts } from "./modules/monitor/cache/route";
import {
  createDiagnosticsRoute,
  diagnosticsRouteContracts,
} from "./modules/monitor/diagnostics/route";
import {
  createNotificationMonitorRoute,
  notificationMonitorRouteContracts,
} from "./modules/monitor/notifications/route";
import {
  createOnlineMonitorRoute,
  onlineMonitorRouteContracts,
} from "./modules/monitor/online/route";
import {
  createQueueMonitorRoute,
  queueMonitorRouteContracts,
} from "./modules/monitor/queues/route";
import {
  createServerMonitorRoute,
  serverMonitorRouteContracts,
} from "./modules/monitor/server/route";
import { createNoticesRoute, noticesRouteContracts } from "./modules/notices/route";
import {
  createNotificationsRoute,
  notificationsRouteContracts,
} from "./modules/notifications/route";
import { createRolesRoute, rolesRouteContracts } from "./modules/roles/route";
import {
  createCredentialAuthRoute,
  credentialAuthRouteContracts,
} from "./modules/sessions/auth-route";
import { createSessionsRoute, sessionsRouteContracts } from "./modules/sessions/route";
import { createSettingsRoute, settingsRouteContracts } from "./modules/settings/route";
import { createSsoRoute, ssoRouteContracts } from "./modules/sso/route";
import { createStorageRoute, storageRouteContracts } from "./modules/storage/route";
import { createUsersRoute, usersRouteContracts } from "./modules/users/route";
import { createWebhooksRoute, webhooksRouteContracts } from "./modules/webhooks";

interface MountOptions {
  excel: ExcelModules;
  healthDeps: HealthRouteDeps;
  captchaPublicConfig?: PublicCaptchaConfig;
  captcha?: CaptchaConfig | null;
  sseHeartbeatMs?: number;
  sseSessionCheckIntervalMs?: number;
  enableDemoModules?: boolean;
  loadAttachmentInputs: AgentConfig["loadAttachmentInputs"];
  phoenixUrl?: () => string | undefined;
  observability: ObservabilityOptions;
  skillSource: SkillSourceOptions;
  sandboxRunner?: AgentConfig["sandboxRunner"];
  sandboxAllowedHosts?: readonly string[];
  mcpAllowedHosts?: readonly string[];
}

interface RouteGroup {
  contracts: readonly RouteConfig[];
  bind: (runtime: ApiRuntime, options: MountOptions) => ReturnType<typeof createOpenAPIApp>;
}

const routeGroups = [
  { contracts: healthRouteContracts, bind: (_, options) => createHealthRoute(options.healthDeps) },
  {
    contracts: authConfigRouteContracts,
    bind: (runtime, options) =>
      createAuthConfigRoute(runtime.mailConfigured, options.captchaPublicConfig),
  },
  {
    contracts: credentialAuthRouteContracts,
    bind: (runtime, options) => createCredentialAuthRoute(runtime, options),
  },
  { contracts: ssoRouteContracts, bind: createSsoRoute },
  { contracts: apiKeyRouteContracts, bind: createApiKeyRoute },
  { contracts: meRouteContracts, bind: createMeRoute },
  { contracts: dashboardRouteContracts, bind: createDashboardRoute },
  { contracts: authzRouteContracts, bind: createAuthzRoute },
  { contracts: departmentsRouteContracts, bind: createDepartmentsRoute },
  { contracts: dictionariesRouteContracts, bind: createDictionariesRoute },
  { contracts: configsRouteContracts, bind: createConfigsRoute },
  { contracts: settingsRouteContracts, bind: createSettingsRoute },
  { contracts: noticesRouteContracts, bind: createNoticesRoute },
  { contracts: notificationsRouteContracts, bind: createNotificationsRoute },
  { contracts: rolesRouteContracts, bind: createRolesRoute },
  { contracts: usersRouteContracts, bind: createUsersRoute },
  { contracts: sessionsRouteContracts, bind: createSessionsRoute },
  { contracts: logsRouteContracts, bind: createLogsRoute },
  { contracts: notificationMonitorRouteContracts, bind: createNotificationMonitorRoute },
  { contracts: onlineMonitorRouteContracts, bind: createOnlineMonitorRoute },
  { contracts: cacheMonitorRouteContracts, bind: createCacheMonitorRoute },
  { contracts: diagnosticsRouteContracts, bind: createDiagnosticsRoute },
  { contracts: queueMonitorRouteContracts, bind: createQueueMonitorRoute },
  { contracts: serverMonitorRouteContracts, bind: (runtime) => createServerMonitorRoute(runtime) },
  { contracts: jobsRouteContracts, bind: createJobsRoute },
  { contracts: storageRouteContracts, bind: createStorageRoute },
  { contracts: webhooksRouteContracts, bind: createWebhooksRoute },
  {
    contracts: eventsRouteContracts,
    bind: (runtime, options) =>
      createEventsRoute(runtime, {
        heartbeatMs: options.sseHeartbeatMs,
        sessionCheckIntervalMs: options.sseSessionCheckIntervalMs,
      }),
  },
] satisfies readonly RouteGroup[];

const aiRouteGroups = [
  { contracts: automationRouteContracts, bind: createAutomationRoute },
  { contracts: knowledgeRouteContracts, bind: createKnowledgeRoute },
  { contracts: definitionRouteContracts, bind: createDefinitionRoute },
  { contracts: evaluationRouteContracts, bind: createEvaluationRoute },
  { contracts: approvalRouteContracts, bind: createApprovalRoute },
  { contracts: agentRouteContracts, bind: createAgentRoute },
  {
    contracts: agentAttachmentRouteContracts,
    bind: (runtime, opts) => createAgentAttachmentRoute(runtime, opts.loadAttachmentInputs),
  },
  { contracts: agentModelRouteContracts, bind: createAgentModelRoute },
  { contracts: sandboxRouteContracts, bind: createSandboxRoute },
  {
    contracts: observabilityRouteContracts,
    bind: (runtime, options) => createObservabilityRoute(runtime, options.observability),
  },
  { contracts: agentSettingsRouteContracts, bind: createAgentSettingsRoute },
  {
    contracts: skillRouteContracts,
    bind: (runtime, options) => createSkillRoute(runtime, options.skillSource),
  },
  {
    contracts: agentRunsRouteContracts,
    bind: (runtime, options) => createAgentRunsRoute(runtime, { phoenixUrl: options.phoenixUrl }),
  },
  {
    contracts: mcpServerRouteContracts,
    bind: (runtime, options) =>
      createMcpServerRoute(runtime, { allowedHosts: options.mcpAllowedHosts }),
  },
  { contracts: meteringRouteContracts, bind: createMeteringRoute },
] satisfies readonly RouteGroup[];

const demoRouteGroups = [
  { contracts: attachmentExampleRouteContracts, bind: createAttachmentExampleRoute },
] satisfies readonly RouteGroup[];

function getRouteGroups(excel: ExcelModules, enableDemoModules = false): readonly RouteGroup[] {
  return [
    ...excel.imports,
    ...routeGroups,
    ...aiRouteGroups,
    ...(enableDemoModules ? demoRouteGroups : []),
    excel.exports,
  ];
}

export function mountOpenApiRoutes(
  app: ReturnType<typeof createOpenAPIApp>,
  runtime: ApiRuntime,
  options: MountOptions,
) {
  for (const { bind } of getRouteGroups(options.excel, options.enableDemoModules)) {
    app.route("/", bind(runtime, options));
  }
}

export function createOpenApiDocument(
  options: {
    readonly includeDemoModules?: boolean;
  } = {},
) {
  const app = createOpenAPIApp();
  // The CLI needs only schemas. Constructing routers here would also construct their services.
  for (const { contracts } of getRouteGroups(productionExcel, options.includeDemoModules ?? true)) {
    for (const contract of contracts) app.openAPIRegistry.registerPath(contract);
  }
  return app.getOpenAPI31Document(OPENAPI_DOCUMENT_CONFIG);
}
