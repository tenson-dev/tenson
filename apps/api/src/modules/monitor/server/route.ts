import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { errorResponses, createOpenAPIApp, jsonResponse } from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { serverMonitorResponseSchema } from "./schema";
import { listServerNodes } from "./service";

const getServerMonitorRoute = createRoute({
  method: "get",
  path: "/api/monitor/server",
  tags: ["Monitor"],
  summary: "Get server info",
  description: "Read telemetry for active API and Worker nodes",
  responses: {
    200: jsonResponse("Active node telemetry snapshots", serverMonitorResponseSchema),
    ...errorResponses(401, 403),
  },
});

export const serverMonitorRouteContracts = [getServerMonitorRoute];

export function createServerMonitorRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  router.openapi(
    {
      ...getServerMonitorRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_SERVER_VIEW }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json({ nodes: await listServerNodes(runtime.redis) }, 200);
    },
  );

  return router;
}
