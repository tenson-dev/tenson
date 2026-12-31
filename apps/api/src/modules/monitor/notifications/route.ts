import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { getRequestPreferences } from "../../../lib/http/i18n";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthzContext } from "../../../middlewares/auth";
import { deliveryId, listQuery, listResponse, replayRequest, replayResult } from "./schema";
import { createNotificationMonitorService } from "./service";

const list = createRoute({
  method: "get",
  path: "/api/monitor/notifications/deliveries",
  tags: ["Monitor"],
  summary: "List redacted Notification Deliveries within Data Scope",
  request: { query: listQuery },
  responses: {
    200: jsonResponse("Paginated Notification Deliveries", listResponse),
    ...errorResponses(400, 401, 403),
  },
});

const replay = createRoute({
  method: "post",
  path: "/api/monitor/notifications/deliveries/{id}/replay",
  tags: ["Monitor"],
  summary: "Replay a dead-letter Notification Delivery",
  request: { params: deliveryId },
  responses: {
    200: jsonResponse("Child Notification Delivery", deliveryId),
    ...errorResponses(400, 401, 403, 404, 409, 429),
  },
});

const batchReplay = createRoute({
  method: "post",
  path: "/api/monitor/notifications/deliveries/batch-replay",
  tags: ["Monitor"],
  summary: "Preview or replay dead-letter Notification Deliveries by ID or filter",
  request: { body: requiredJsonBody(replayRequest) },
  responses: {
    200: jsonResponse("Batch replay summary", replayResult),
    ...errorResponses(400, 401, 403, 404, 409, 429),
  },
});

export const notificationMonitorRouteContracts = [list, replay, batchReplay];

export function createNotificationMonitorRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createNotificationMonitorService(
    runtime.db,
    runtime.notifications,
    runtime.fieldCryptoKeyRing,
  );
  router.openapi(
    { ...list, middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_NOTIFICATION_LIST }) },
    async (c) =>
      c.json(
        await service.list(
          requireAuthzContext(c),
          c.req.valid("query"),
          getRequestPreferences(c).locale,
        ),
        200,
      ),
  );
  const protectReplay = (action: string) =>
    runtime.protect({
      permission: PERMISSIONS.MONITOR_NOTIFICATION_REPLAY,
      rateTier: "sensitive",
      audit: { action, omitRequestBody: true },
    });
  router.openapi(
    { ...replay, middleware: protectReplay("monitor:notification:replay") },
    async (c) =>
      c.json(
        await service.replay(
          requireAuthzContext(c),
          c.req.valid("param").id,
          getRequestPreferences(c).locale,
        ),
        200,
      ),
  );
  router.openapi(
    { ...batchReplay, middleware: protectReplay("monitor:notification:batch-replay") },
    async (c) =>
      c.json(
        await service.batchReplay(
          requireAuthzContext(c),
          c.req.valid("json"),
          getRequestPreferences(c).locale,
        ),
        200,
      ),
  );
  return router;
}
