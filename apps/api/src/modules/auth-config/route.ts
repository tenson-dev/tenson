import { createRoute, z } from "@hono/zod-openapi";

import { createOpenAPIApp, jsonResponse } from "../../lib/openapi";

export const authConfigResponseSchema = z
  .object({
    aiEnabled: z.literal(true).optional(),
    captcha: z.object({
      provider: z.enum(["none", "cloudflare-turnstile", "altcha"]),
      siteKey: z.string().nullable(),
    }),
  })
  .openapi("AuthConfigResponse");

export type PublicCaptchaConfig = z.infer<typeof authConfigResponseSchema>["captcha"];

const getAuthConfigRoute = createRoute({
  method: "get",
  path: "/api/auth-config",
  tags: ["Auth"],
  summary: "Get public runtime authentication UI configuration",
  responses: {
    200: jsonResponse("Non-secret runtime authentication settings", authConfigResponseSchema),
  },
});

export const authConfigRouteContracts = [getAuthConfigRoute];

export function createAuthConfigRoute(captchaConfig?: PublicCaptchaConfig, aiEnabled = false) {
  const router = createOpenAPIApp();
  const resolved: PublicCaptchaConfig = captchaConfig ?? {
    provider: "none",
    siteKey: null,
  };

  router.openapi(getAuthConfigRoute, (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ captcha: resolved, ...(aiEnabled && { aiEnabled: true as const }) }, 200);
  });

  return router;
}
