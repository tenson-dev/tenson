import { createRoute } from "@hono/zod-openapi";

import { createOpenAPIApp, errorResponses, jsonResponse } from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { dashboardOverviewQuerySchema, dashboardOverviewResponseSchema } from "./schema";
import { createDashboardService } from "./service";

const getDashboardOverviewRoute = createRoute({
  method: "get",
  path: "/api/dashboard/overview",
  tags: ["Dashboard"],
  summary: "Get dashboard overview",
  description:
    "Read permission- and Data Scope-aware operational overview metrics for the Dashboard",
  request: { query: dashboardOverviewQuerySchema },
  responses: {
    200: jsonResponse("Dashboard overview metrics", dashboardOverviewResponseSchema),
    ...errorResponses(401),
  },
});

export const dashboardRouteContracts = [getDashboardOverviewRoute];

export function createDashboardRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createDashboardService(runtime.db);

  router.openapi(
    {
      ...getDashboardOverviewRoute,
      middleware: runtime.protect({}),
    },
    async (c) => {
      const { days } = c.req.valid("query");
      const actor = requireAuthzContext(c);
      const impersonated = Boolean(c.get("auth")?.impersonatedBy);
      const overview = await service.getOverview(actor, {
        days: days === "30" ? 30 : 7,
        impersonated,
      });
      return c.json(overview, 200);
    },
  );

  return router;
}
