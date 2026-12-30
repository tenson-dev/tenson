import { createRoute, z } from "@hono/zod-openapi";

import { createOpenAPIApp, jsonResponse } from "../../lib/http/openapi";

export const authConfigResponseSchema = z
  .object({
    mailConfigured: z.boolean(),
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
  summary: "Get auth config",
  description: "Get public runtime authentication UI configuration",
  responses: {
    200: jsonResponse("Non-secret runtime authentication settings", authConfigResponseSchema),
  },
});

export const authConfigRouteContracts = [getAuthConfigRoute];

export function createAuthConfigRoute(
  mailConfigured: boolean,
  captchaConfig?: PublicCaptchaConfig,
) {
  const router = createOpenAPIApp();
  const resolved: PublicCaptchaConfig = captchaConfig ?? {
    provider: "none",
    siteKey: null,
  };

  router.openapi(getAuthConfigRoute, (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ captcha: resolved, mailConfigured }, 200);
  });

  return router;
}
