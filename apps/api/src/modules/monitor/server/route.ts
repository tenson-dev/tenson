import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { errorResponses, createOpenAPIApp, jsonResponse } from "../../../lib/openapi";
import type { ApiRuntime } from "../../../lib/runtime";
import { serverMonitorResponseSchema } from "./schema";
import { createServerMonitorService, type CreateServerMonitorServiceOptions } from "./service";

const getServerMonitorRoute = createRoute({
  method: "get",
  path: "/api/monitor/server",
  tags: ["Monitor"],
  summary: "Read throttled host CPU, memory, disk, and Node.js runtime telemetry",
  responses: {
    200: jsonResponse("Host and Node.js process telemetry snapshot", serverMonitorResponseSchema),
    ...errorResponses(401, 403),
  },
});

export const serverMonitorRouteContracts = [getServerMonitorRoute];

export function createServerMonitorRoute(
  runtime: ApiRuntime,
  options?: CreateServerMonitorServiceOptions,
) {
  const router = createOpenAPIApp();
  const service = createServerMonitorService(options);

  router.openapi(
    {
      ...getServerMonitorRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_SERVER_VIEW }),
    },
    async (c) => {
      const snapshot = await service.getSnapshot();
      return c.json(snapshot, 200);
    },
  );

  return router;
}
