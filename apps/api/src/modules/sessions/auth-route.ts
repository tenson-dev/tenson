import { createRoute, z } from "@hono/zod-openapi";
import type { CaptchaConfig } from "@workspace/auth/server";
import { ERROR_CODES } from "@workspace/shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

import { DomainError } from "../../lib/errors";
import { type AppBindings, createOpenAPIApp, resolveRequestClientIp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { createCaptchaMiddleware } from "../../middlewares/captcha";
import { createTrustedOriginMiddleware } from "../../middlewares/trusted-origin";
import { currentSessionResponseSchema } from "./schema";

const signInBodySchema = z
  .strictObject({
    username: z.string().trim().min(1),
    password: z.string().min(1),
  })
  .openapi("SignInRequest");

const signInResponseSchema = currentSessionResponseSchema
  .pick({ userId: true, username: true, name: true })
  .openapi("SignInResponse");

const signOutResponseSchema = z.object({ signedOut: z.literal(true) }).openapi("SignOutResponse");

const sessionCookieHeaders = {
  "Set-Cookie": {
    description: "One or more separate HttpOnly Session Cookie headers",
    schema: { type: "string" },
  },
} as const;

const rateLimitResponse = {
  ...errorResponses(429)[429],
  headers: {
    "RateLimit-Limit": { schema: { type: "integer" } },
    "RateLimit-Remaining": { schema: { type: "integer" } },
    "RateLimit-Reset": {
      schema: { type: "integer" },
      description: "Seconds until the window resets",
    },
    "Retry-After": {
      schema: { type: "integer" },
      description: "Seconds until requests may resume",
    },
  },
} as const;

function getLoginAttempt(c: Context<AppBindings>, username: string) {
  return {
    username,
    ip: resolveRequestClientIp(c),
    userAgent: c.req.header("user-agent") ?? null,
  };
}

export function createCredentialAuthRoute(
  runtime: ApiRuntime,
  options: { trustedOrigins?: readonly string[]; captcha?: CaptchaConfig | null },
) {
  const router = createOpenAPIApp();
  const checkOrigin = createTrustedOriginMiddleware(options.trustedOrigins ?? []);
  const verifyCaptcha = createCaptchaMiddleware(options.captcha, async (c, reason) => {
    // The OpenAPI body validator runs after route middleware. Log CAPTCHA rejection only when
    // the actual request body has a valid sign-in shape.
    const body = signInBodySchema.safeParse(await c.req.json<unknown>().catch(() => null));
    if (body.success) {
      await runtime.sessionGovernance.recordSignInFailure(
        getLoginAttempt(c, body.data.username),
        reason,
      );
    }
  });

  const signInRoute = createRoute({
    method: "post",
    path: "/api/auth/sign-in",
    tags: ["Auth"],
    summary: "Sign in a User with credentials and issue a Session Cookie",
    middleware: [checkOrigin, runtime.loginRateLimit, verifyCaptcha],
    request: {
      headers: z.object({
        "x-captcha-response": z.string().optional().openapi({
          description: "Required when Turnstile CAPTCHA is enabled",
        }),
      }),
      body: {
        required: true,
        content: { "application/json": { schema: signInBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Authenticated User with a new Session Cookie",
        content: { "application/json": { schema: signInResponseSchema } },
        headers: sessionCookieHeaders,
      },
      ...errorResponses(400, 401, 403),
      429: rateLimitResponse,
    },
  });

  const signOutRoute = createRoute({
    method: "post",
    path: "/api/auth/sign-out",
    tags: ["Auth"],
    summary: "Revoke the current Session and clear its Cookies",
    middleware: [checkOrigin, runtime.publicRateLimit],
    responses: {
      200: {
        description: "Session revoked or already absent",
        content: { "application/json": { schema: signOutResponseSchema } },
        headers: sessionCookieHeaders,
      },
      ...errorResponses(403, 503),
      429: rateLimitResponse,
    },
  });

  router.onError((error) => {
    // Match schema validation errors when Hono rejects malformed JSON or its media type.
    if (error instanceof HTTPException && (error.status === 400 || error.status === 415)) {
      throw new DomainError(400, ERROR_CODES.BAD_REQUEST, "请提供有效的 JSON 登录数据。");
    }
    throw error;
  });

  router.openapi(
    signInRoute,
    async (c) => {
      const { username, password } = c.req.valid("json");
      const { user, setCookies } = await runtime.sessionGovernance.signIn({
        ...getLoginAttempt(c, username),
        password,
      });
      for (const cookie of setCookies) {
        c.header("Set-Cookie", cookie, { append: true });
      }
      c.header("Cache-Control", "no-store");
      return c.json({ userId: user.id, username: user.username ?? null, name: user.name }, 200);
    },
    (result) => {
      if (!result.success) {
        throw new DomainError(400, ERROR_CODES.BAD_REQUEST, "请提供用户名和密码。");
      }
    },
  );

  router.openapi(signOutRoute, async (c) => {
    const { setCookies } = await runtime.sessionGovernance.signOut(c.req.raw.headers);
    for (const cookie of setCookies) {
      c.header("Set-Cookie", cookie, { append: true });
    }
    c.header("Cache-Control", "no-store");
    return c.json({ signedOut: true as const }, 200);
  });

  return router;
}
