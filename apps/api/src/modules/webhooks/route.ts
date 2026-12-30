import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { getRequestPreferences } from "../../lib/http/i18n";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext } from "../../middlewares/auth";
import {
  batchReplayBodySchema,
  batchReplayResponseSchema,
  createWebhookBodySchema,
  listWebhookDeliveriesQuerySchema,
  listWebhookDeliveriesResponseSchema,
  listWebhooksQuerySchema,
  listWebhooksResponseSchema,
  rotateWebhookSecretResponseSchema,
  updateWebhookBodySchema,
  webhookDeliveryDetailSchema,
  webhookDeliveryIdParamSchema,
  webhookDeliveryItemSchema,
  webhookEventCatalogResponseSchema,
  webhookIdParamSchema,
  webhookSubscriptionItemSchema,
  webhookSubscriptionWithSecretSchema,
} from "./schema";

const listWebhookEventsRoute = createRoute({
  method: "get",
  path: "/api/webhooks/events",
  tags: ["Webhooks"],
  summary: "List webhook events",
  description: "List subscribable Outbound Webhook domain events",
  responses: {
    200: jsonResponse("Subscribable webhook events", webhookEventCatalogResponseSchema),
    ...errorResponses(401, 403),
  },
});

const listWebhooksRoute = createRoute({
  method: "get",
  path: "/api/webhooks",
  tags: ["Webhooks"],
  summary: "List webhooks",
  description: "List Outbound Webhook subscriptions",
  request: { query: listWebhooksQuerySchema },
  responses: {
    200: jsonResponse("Paginated webhook subscriptions", listWebhooksResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const createWebhookRoute = createRoute({
  method: "post",
  path: "/api/webhooks",
  tags: ["Webhooks"],
  summary: "Create webhook",
  description: "Create an Outbound Webhook subscription and return its one-time signing secret",
  request: { body: requiredJsonBody(createWebhookBodySchema) },
  responses: {
    201: jsonResponse("Created webhook subscription", webhookSubscriptionWithSecretSchema),
    ...errorResponses(400, 401, 403),
  },
});

const updateWebhookRoute = createRoute({
  method: "patch",
  path: "/api/webhooks/{id}",
  tags: ["Webhooks"],
  summary: "Update webhook",
  description: "Update an Outbound Webhook subscription",
  request: {
    params: webhookIdParamSchema,
    body: requiredJsonBody(updateWebhookBodySchema),
  },
  responses: {
    200: jsonResponse("Updated webhook subscription", webhookSubscriptionItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const deleteWebhookRoute = createRoute({
  method: "delete",
  path: "/api/webhooks/{id}",
  tags: ["Webhooks"],
  summary: "Delete webhook",
  description: "Delete an Outbound Webhook subscription and its delivery logs",
  request: { params: webhookIdParamSchema },
  responses: {
    200: jsonResponse(
      "Deleted webhook subscription",
      z.object({ deleted: z.literal(true), id: z.number().int() }),
    ),
    ...errorResponses(400, 401, 403, 404),
  },
});

const rotateWebhookSecretRoute = createRoute({
  method: "post",
  path: "/api/webhooks/{id}/rotate-secret",
  tags: ["Webhooks"],
  summary: "Rotate webhook secret",
  description: "Rotate an Outbound Webhook signing secret and return the new one-time secret",
  request: { params: webhookIdParamSchema },
  responses: {
    200: jsonResponse("Rotated signing secret", rotateWebhookSecretResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const testWebhookRoute = createRoute({
  method: "post",
  path: "/api/webhooks/{id}/test",
  tags: ["Webhooks"],
  summary: "Test webhook",
  description: "Enqueue a test event delivery for an enabled Outbound Webhook subscription",
  request: { params: webhookIdParamSchema },
  responses: {
    202: jsonResponse("Test webhook delivery enqueued", webhookDeliveryItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const listWebhookDeliveriesRoute = createRoute({
  method: "get",
  path: "/api/webhooks/deliveries",
  tags: ["Webhooks"],
  summary: "List webhook deliveries",
  description: "List Outbound Webhook delivery logs",
  request: { query: listWebhookDeliveriesQuerySchema },
  responses: {
    200: jsonResponse("Paginated webhook deliveries", listWebhookDeliveriesResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const getWebhookDeliveryRoute = createRoute({
  method: "get",
  path: "/api/webhooks/deliveries/{id}",
  tags: ["Webhooks"],
  summary: "Get webhook delivery",
  description: "Get Outbound Webhook delivery detail including payload and response excerpt",
  request: { params: webhookDeliveryIdParamSchema },
  responses: {
    200: jsonResponse("Webhook delivery detail", webhookDeliveryDetailSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const batchReplayRoute = createRoute({
  method: "post",
  path: "/api/webhooks/deliveries/batch-replay",
  tags: ["Webhooks"],
  summary: "Batch replay deliveries",
  description: "Preview or replay up to 500 failed or dead-letter deliveries",
  request: { body: requiredJsonBody(batchReplayBodySchema) },
  responses: {
    200: jsonResponse("Batch replay summary", batchReplayResponseSchema),
    ...errorResponses(400, 401, 403, 429),
  },
});

const replayWebhookDeliveryRoute = createRoute({
  method: "post",
  path: "/api/webhooks/deliveries/{id}/replay",
  tags: ["Webhooks"],
  summary: "Replay delivery",
  description: "Manually replay a failed or dead-letter Outbound Webhook delivery",
  request: { params: webhookDeliveryIdParamSchema },
  responses: {
    202: jsonResponse("Replayed webhook delivery enqueued", webhookDeliveryItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

export const webhooksRouteContracts = [
  listWebhookEventsRoute,
  listWebhookDeliveriesRoute,
  getWebhookDeliveryRoute,
  batchReplayRoute,
  replayWebhookDeliveryRoute,
  listWebhooksRoute,
  createWebhookRoute,
  updateWebhookRoute,
  deleteWebhookRoute,
  rotateWebhookSecretRoute,
  testWebhookRoute,
];

export function createWebhooksRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const { service } = runtime.webhooksModule;

  router.openapi(
    {
      ...listWebhookEventsRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_WEBHOOK_LIST }),
    },
    (c) => c.json(service.listEventCatalog(getRequestPreferences(c).locale), 200),
  );

  router.openapi(
    {
      ...listWebhookDeliveriesRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_WEBHOOK_LIST }),
    },
    async (c) => c.json(await service.listDeliveries(c.req.valid("query")), 200),
  );

  router.openapi(
    {
      ...getWebhookDeliveryRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_WEBHOOK_LIST }),
    },
    async (c) => c.json(await service.getDeliveryById(c.req.valid("param").id), 200),
  );

  router.openapi(
    {
      ...batchReplayRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_WEBHOOK_REPLAY,
        rateTier: "sensitive",
        audit: "system:webhook:replay",
      }),
    },
    async (c) => c.json(await service.batchReplay(c.req.valid("json")), 200),
  );

  router.openapi(
    {
      ...replayWebhookDeliveryRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_WEBHOOK_REPLAY,
        rateTier: "sensitive",
        audit: "system:webhook:replay",
      }),
    },
    async (c) => c.json(await service.replayDelivery(c.req.valid("param").id), 202),
  );

  router.openapi(
    {
      ...listWebhooksRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_WEBHOOK_LIST }),
    },
    async (c) => c.json(await service.listSubscriptions(c.req.valid("query")), 200),
  );

  router.openapi(
    {
      ...createWebhookRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_WEBHOOK_CREATE,
        audit: "system:webhook:create",
      }),
    },
    async (c) => {
      const created = await service.createSubscription(
        c.req.valid("json"),
        requireAuthContext(c).userId,
      );
      c.header("Cache-Control", "no-store");
      return c.json(created, 201);
    },
  );

  router.openapi(
    {
      ...updateWebhookRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_WEBHOOK_UPDATE,
        audit: "system:webhook:update",
      }),
    },
    async (c) =>
      c.json(
        await service.updateSubscription(
          c.req.valid("param").id,
          c.req.valid("json"),
          requireAuthContext(c).userId,
        ),
        200,
      ),
  );

  router.openapi(
    {
      ...deleteWebhookRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_WEBHOOK_DELETE,
        audit: "system:webhook:delete",
      }),
    },
    async (c) => c.json(await service.deleteSubscription(c.req.valid("param").id), 200),
  );

  router.openapi(
    {
      ...rotateWebhookSecretRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_WEBHOOK_UPDATE,
        rateTier: "sensitive",
        audit: "system:webhook:rotate-secret",
      }),
    },
    async (c) => {
      const rotated = await service.rotateSecret(
        c.req.valid("param").id,
        requireAuthContext(c).userId,
      );
      c.header("Cache-Control", "no-store");
      return c.json(rotated, 200);
    },
  );

  router.openapi(
    {
      ...testWebhookRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_WEBHOOK_TEST,
        rateTier: "sensitive",
        audit: "system:webhook:test",
      }),
    },
    async (c) =>
      c.json(
        await service.sendTestEvent(c.req.valid("param").id, requireAuthContext(c).userId),
        202,
      ),
  );

  return router;
}
