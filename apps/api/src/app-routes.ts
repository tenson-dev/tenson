import type { RouteConfig } from "@hono/zod-openapi";

import { exportModules } from "./lib/export-modules";
import { createOpenAPIApp, OPENAPI_DOCUMENT_CONFIG } from "./lib/openapi";
import type { ApiRuntime } from "./lib/runtime";
import type { CaptchaConfig } from "./middlewares/captcha";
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
  createExportContract,
  createExportsRoute,
  exportsRouteContracts,
} from "./modules/exports/route";
import {
  createHealthRoute,
  healthRouteContracts,
  type HealthRouteDeps,
} from "./modules/health/route";
import { createJobsRoute, jobsRouteContracts } from "./modules/jobs/route";
import { createLogsRoute, logsRouteContracts } from "./modules/logs/route";
import { createMeRoute, meRouteContracts } from "./modules/me/route";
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
import { createStorageRoute, storageRouteContracts } from "./modules/storage/route";
import { createUsersRoute, usersRouteContracts, userImportRoutes } from "./modules/users/route";

interface MountOptions {
  imports: readonly ImportRouteGroup[];
  healthDeps: HealthRouteDeps;
  captchaPublicConfig?: PublicCaptchaConfig;
  captcha?: CaptchaConfig | null;
  trustedOrigins?: readonly string[];
  sseHeartbeatMs?: number;
}

interface RouteGroup {
  contracts: readonly RouteConfig[];
  bind: (runtime: ApiRuntime, options: MountOptions) => ReturnType<typeof createOpenAPIApp>;
}

export interface ImportRouteGroup extends RouteGroup {
  readonly path: string;
}

export const importRoutes: readonly ImportRouteGroup[] = [userImportRoutes];

const routeGroups = [
  { contracts: healthRouteContracts, bind: (_, options) => createHealthRoute(options.healthDeps) },
  {
    contracts: authConfigRouteContracts,
    bind: (_, options) => createAuthConfigRoute(options.captchaPublicConfig),
  },
  {
    contracts: credentialAuthRouteContracts,
    bind: (runtime, options) => createCredentialAuthRoute(runtime, options),
  },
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
  { contracts: attachmentExampleRouteContracts, bind: createAttachmentExampleRoute },
  {
    contracts: [
      ...exportsRouteContracts,
      ...exportModules.map(({ endpoint }) => createExportContract(endpoint)),
    ],
    bind: createExportsRoute,
  },
  {
    contracts: eventsRouteContracts,
    bind: (runtime, options) => createEventsRoute(runtime, { heartbeatMs: options.sseHeartbeatMs }),
  },
] satisfies readonly RouteGroup[];

export function mountOpenApiRoutes(
  app: ReturnType<typeof createOpenAPIApp>,
  runtime: ApiRuntime,
  options: MountOptions,
) {
  for (const { bind } of [...options.imports, ...routeGroups])
    app.route("/", bind(runtime, options));
}

export function createOpenApiDocument() {
  const app = createOpenAPIApp();
  // The CLI needs only schemas. Constructing routers here would also construct their services.
  for (const { contracts } of [...importRoutes, ...routeGroups]) {
    for (const contract of contracts) app.openAPIRegistry.registerPath(contract);
  }
  return app.getOpenAPI31Document(OPENAPI_DOCUMENT_CONFIG);
}
