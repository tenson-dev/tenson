import { createRoute, z } from "@hono/zod-openapi";
import { newPasswordSchema } from "@workspace/shared";

import { createOpenAPIApp, resolveRequestClientIp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { createAuditMiddlewareFactory } from "../../middlewares/audit";

export function createPasswordRecoveryRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const audit = createAuditMiddlewareFactory({ db: runtime.db });
  const responses = {
    200: {
      description: "Request processed",
      content: { "application/json": { schema: z.object({ accepted: z.literal(true) }) } },
    },
    ...errorResponses(400, 429),
  };

  const forgotPassword = createRoute({
    method: "post",
    path: "/api/auth-recovery/forgot-password",
    tags: ["Auth"],
    summary: "Request a password reset email",
    middleware: [
      runtime.publicSensitiveRateLimit,
      audit("auth:password:request-reset", { failClosedRequestFields: ["email"] }),
    ],
    request: {
      headers: z.object({ "x-captcha-response": z.string().optional() }),
      body: {
        required: true,
        content: {
          "application/json": {
            schema: z.strictObject({ email: z.email("请输入合法的邮箱地址") }),
          },
        },
      },
    },
    responses,
  });

  const resetPassword = createRoute({
    method: "post",
    path: "/api/auth-recovery/reset-password",
    tags: ["Auth"],
    summary: "Consume a password reset credential and revoke existing Sessions",
    middleware: [
      runtime.publicSensitiveRateLimit,
      audit("auth:password:reset", { failClosedRequestFields: ["token", "newPassword"] }),
    ],
    request: {
      body: {
        required: true,
        content: {
          "application/json": {
            schema: z.strictObject({
              token: z.string().min(1, "重置链接已失效，请重新申请").max(256),
              newPassword: newPasswordSchema,
            }),
          },
        },
      },
    },
    responses,
  });

  router.openapi(forgotPassword, async (c) => {
    await runtime.sessionGovernance.requestPasswordReset({
      email: c.req.valid("json").email.toLowerCase(),
      captchaResponse: c.req.valid("header")["x-captcha-response"],
      clientIp: resolveRequestClientIp(c),
      signal: c.req.raw.signal,
    });
    return c.json({ accepted: true as const }, 200);
  });

  router.openapi(resetPassword, async (c) => {
    await runtime.sessionGovernance.resetPassword(c.req.valid("json"));
    return c.json({ accepted: true as const }, 200);
  });
  return router;
}
