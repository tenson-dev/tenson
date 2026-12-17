import type { RouteConfig } from "@hono/zod-openapi";

import { type ExcelModules, productionExcel } from "./lib/excel-modules";
import { createOpenAPIApp, OPENAPI_DOCUMENT_CONFIG } from "./lib/openapi";
import type { ApiRuntime } from "./lib/runtime";
import type { CaptchaConfig } from "./middlewares/captcha";
import type { AgentConfig } from "./modules/agent/chat";
import { agentRouteContracts, createAgentRoute } from "./modules/agent/route";
import { createSkillRoute, skillRouteContracts } from "./modules/agent/skills/route";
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
  createOnlineMonitorRoute,
  onlineMonitorRouteContracts,
} from "./modules/monitor/online/route";
import {
  createServerMonitorRoute,
  serverMonitorRouteContracts,
} from "./modules/monitor/server/route";
import { createNoticesRoute, noticesRouteContracts } from "./modules/notices/route";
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
  aiEnabled?: boolean;
  skills?: AgentConfig["skills"];
}

interface RouteGroup {
  contracts: readonly RouteConfig[];
  bind: (runtime: ApiRuntime, options: MountOptions) => ReturnType<typeof createOpenAPIApp>;
}

const routeGroups = [
  { contracts: healthRouteContracts, bind: (_, options) => createHealthRoute(options.healthDeps) },
  {
    contracts: authConfigRouteContracts,
    bind: (_, options) => createAuthConfigRoute(options.captchaPublicConfig, options.aiEnabled),
  },
  {
    contracts: credentialAuthRouteContracts,
    bind: (runtime, options) => createCredentialAuthRoute(runtime, options),
  },
  { contracts: ssoRouteContracts, bind: createSsoRoute },
  { contracts: apiKeyRouteContracts, bind: createApiKeyRoute },
  { contracts: meRouteContracts, bind: createMeRoute },
  { contracts: authzRouteContracts, bind: createAuthzRoute },
  { contracts: departmentsRouteContracts, bind: createDepartmentsRoute },
  { contracts: dictionariesRouteContracts, bind: createDictionariesRoute },
  { contracts: configsRouteContracts, bind: createConfigsRoute },
  { contracts: settingsRouteContracts, bind: createSettingsRoute },
  { contracts: noticesRouteContracts, bind: createNoticesRoute },
  { contracts: rolesRouteContracts, bind: createRolesRoute },
  { contracts: usersRouteContracts, bind: createUsersRoute },
  { contracts: sessionsRouteContracts, bind: createSessionsRoute },
  { contracts: logsRouteContracts, bind: createLogsRoute },
  { contracts: onlineMonitorRouteContracts, bind: createOnlineMonitorRoute },
  { contracts: cacheMonitorRouteContracts, bind: createCacheMonitorRoute },
  { contracts: serverMonitorRouteContracts, bind: (runtime) => createServerMonitorRoute(runtime) },
  { contracts: jobsRouteContracts, bind: createJobsRoute },
  { contracts: storageRouteContracts, bind: createStorageRoute },
  { contracts: webhooksRouteContracts, bind: createWebhooksRoute },
  { contracts: meteringRouteContracts, bind: createMeteringRoute },
  {
    contracts: eventsRouteContracts,
    bind: (runtime, options) =>
      createEventsRoute(runtime, {
        heartbeatMs: options.sseHeartbeatMs,
        sessionCheckIntervalMs: options.sseSessionCheckIntervalMs,
      }),
  },
] satisfies readonly RouteGroup[];

const demoRouteGroups = [
  { contracts: attachmentExampleRouteContracts, bind: createAttachmentExampleRoute },
] satisfies readonly RouteGroup[];

function getRouteGroups(
  excel: ExcelModules,
  enableDemoModules = false,
  aiEnabled = false,
): readonly RouteGroup[] {
  return [
    ...excel.imports,
    ...routeGroups,
    ...(aiEnabled
      ? [
          { contracts: agentRouteContracts, bind: createAgentRoute },
          { contracts: skillRouteContracts, bind: createSkillRoute },
        ]
      : []),
    ...(enableDemoModules ? demoRouteGroups : []),
    excel.exports,
  ];
}

export function mountOpenApiRoutes(
  app: ReturnType<typeof createOpenAPIApp>,
  runtime: ApiRuntime,
  options: MountOptions,
) {
  for (const { bind } of getRouteGroups(
    options.excel,
    options.enableDemoModules,
    options.aiEnabled,
  )) {
    app.route("/", bind(runtime, options));
  }
}

export function createOpenApiDocument(
  options: { readonly includeDemoModules?: boolean; readonly includeAgents?: boolean } = {},
) {
  const app = createOpenAPIApp();
  // The CLI needs only schemas. Constructing routers here would also construct their services.
  for (const { contracts } of getRouteGroups(
    productionExcel,
    options.includeDemoModules ?? true,
    options.includeAgents,
  )) {
    for (const contract of contracts) app.openAPIRegistry.registerPath(contract);
  }
  return app.getOpenAPI31Document(OPENAPI_DOCUMENT_CONFIG);
}
