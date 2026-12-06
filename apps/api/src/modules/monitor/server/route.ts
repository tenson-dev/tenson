import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../../lib/runtime";
import { serverMonitorResponseSchema } from "./schema";
import { createServerMonitorService, type CreateServerMonitorServiceOptions } from "./service";

export function createServerMonitorRoute(
  runtime: ApiRuntime,
  options?: CreateServerMonitorServiceOptions,
) {
  const router = createOpenAPIApp();
  const service = createServerMonitorService(options);

  const getServerMonitorRoute = createRoute({
    method: "get",
    path: "/api/monitor/server",
    tags: ["Monitor"],
    summary: "Read throttled host CPU, memory, disk, and Node.js runtime telemetry",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_SERVER_VIEW }),
    responses: {
      200: {
        description: "Host and Node.js process telemetry snapshot",
        content: { "application/json": { schema: serverMonitorResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  router.openapi(getServerMonitorRoute, async (c) => {
    const snapshot = await service.getSnapshot();
    return c.json(snapshot, 200);
  });

  return router;
}
