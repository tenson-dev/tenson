import { createRoute, z } from "@hono/zod-openapi";
import { validationMessage } from "@workspace/shared";
import { ERROR_CODES, newPasswordInputSchema } from "@workspace/shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

import { DomainError } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/i18n";
import {
  errorResponses,
  appendSetCookies,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
  resolveRequestClientIp,
  type AppBindings,
} from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { createAuditMiddlewareFactory } from "../../middlewares/audit";
import { type CaptchaConfig, createCaptchaMiddleware } from "../../middlewares/captcha";
import { createTrustedOriginMiddleware } from "../../middlewares/trusted-origin";
import { usernameFieldSchema } from "../users/schema";
import { currentSessionResponseSchema } from "./schema";

const loginUsernameSchema = z.object({ username: usernameFieldSchema });

const signInBodySchema = loginUsernameSchema
  .extend({ password: z.string().min(1) })
  .strict()
  .openapi("SignInRequest");

const signInResponseSchema = currentSessionResponseSchema
  .pick({ userId: true, username: true, name: true })
  .openapi("SignInResponse");

const signOutResponseSchema = z.object({ signedOut: z.literal(true) }).openapi("SignOutResponse");

const passwordRecoveryResponseSchema = z.object({ accepted: z.literal(true) });

const captchaHeaderSchema = z.object({
  "x-captcha-response": z.string().optional().openapi({
    description: "Required when Turnstile CAPTCHA is enabled",
  }),
});

const sessionCookieHeaders = {
  "Set-Cookie": {
    description: "One HttpOnly Session Cookie named sid for HTTP or __Host-sid for HTTPS",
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

const signInRoute = createRoute({
  method: "post",
  path: "/api/auth/sign-in",
  tags: ["Auth"],
  summary: "Sign in a User with credentials and issue a Session Cookie",
  request: {
    headers: captchaHeaderSchema,
    body: requiredJsonBody(signInBodySchema),
  },
  responses: {
    200: {
      description: "Authenticated User with a new Session Cookie",
      content: { "application/json": { schema: signInResponseSchema } },
      headers: sessionCookieHeaders,
    },
    ...errorResponses(400, 401, 403, 503),
    429: rateLimitResponse,
  },
});

const signOutRoute = createRoute({
  method: "post",
  path: "/api/auth/sign-out",
  tags: ["Auth"],
  summary: "Revoke the current Session and clear its Cookie",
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

const forgotPasswordRoute = createRoute({
  method: "post",
  path: "/api/auth/forgot-password",
  tags: ["Auth"],
  summary: "Request a password reset email",
  request: {
    headers: captchaHeaderSchema,
    body: requiredJsonBody(
      z.strictObject({ email: z.email(validationMessage("validation.emailInvalid")) }),
    ),
  },
  responses: {
    200: jsonResponse("Reset request accepted", passwordRecoveryResponseSchema),
    ...errorResponses(400, 403, 503),
    429: rateLimitResponse,
  },
});

const resetPasswordRoute = createRoute({
  method: "post",
  path: "/api/auth/reset-password",
  tags: ["Auth"],
  summary: "Consume a password reset credential and revoke existing Sessions",
  request: {
    body: requiredJsonBody(
      z.strictObject({
        token: z.string().min(1, validationMessage("validation.resetLinkInvalid")).max(256),
        newPassword: newPasswordInputSchema,
      }),
    ),
  },
  responses: {
    200: jsonResponse("Password reset", passwordRecoveryResponseSchema),
    ...errorResponses(400, 403),
    429: rateLimitResponse,
  },
});

export const credentialAuthRouteContracts = [
  signInRoute,
  signOutRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
];

export function createCredentialAuthRoute(
  runtime: ApiRuntime,
  options: { trustedOrigins?: readonly string[]; captcha?: CaptchaConfig | null },
) {
  const router = createOpenAPIApp();
  const checkOrigin = createTrustedOriginMiddleware(options.trustedOrigins ?? []);
  const audit = createAuditMiddlewareFactory({ db: runtime.db });
  const verifySignInCaptcha = createCaptchaMiddleware(options.captcha, async (c, reason) => {
    // CAPTCHA runs before credential validation. The Login Log only needs a valid username.
    const body = loginUsernameSchema.safeParse(await c.req.json<unknown>().catch(() => null));
    if (body.success) {
      await runtime.sessionGovernance.recordSignInFailure(
        getLoginAttempt(c, body.data.username),
        reason,
      );
    }
  });

  router.onError((error) => {
    // Match schema validation errors when Hono rejects malformed JSON or its media type.
    if (error instanceof HTTPException && (error.status === 400 || error.status === 415)) {
      throw new DomainError(400, ERROR_CODES.BAD_REQUEST, "errors.invalidJson");
    }
    throw error;
  });

  router.openapi(
    { ...signInRoute, middleware: [checkOrigin, runtime.loginRateLimit, verifySignInCaptcha] },
    async (c) => {
      const { username, password } = c.req.valid("json");
      const { user, setCookies } = await runtime.sessionGovernance.signIn({
        ...getLoginAttempt(c, username),
        password,
      });
      appendSetCookies(c, setCookies);
      c.header("Cache-Control", "no-store");
      return c.json({ userId: user.id, username: user.username ?? null, name: user.name }, 200);
    },
    (result) => {
      if (!result.success) {
        throw new DomainError(400, ERROR_CODES.BAD_REQUEST, "errors.credentialsRequired");
      }
    },
  );

  router.openapi(
    { ...signOutRoute, middleware: [checkOrigin, runtime.publicRateLimit] },
    async (c) => {
      const { setCookies } = await runtime.sessionGovernance.signOut(c.req.raw.headers);
      appendSetCookies(c, setCookies);
      c.header("Cache-Control", "no-store");
      return c.json({ signedOut: true as const }, 200);
    },
  );

  router.openapi(
    {
      ...forgotPasswordRoute,
      middleware: [
        checkOrigin,
        runtime.passwordRecoveryRateLimit,
        createCaptchaMiddleware(options.captcha),
        audit("auth:password:request-reset", { failClosedRequestFields: ["email"] }),
      ],
    },
    async (c) => {
      await runtime.sessionGovernance.requestPasswordReset(
        c.req.valid("json").email.toLowerCase(),
        getRequestPreferences(c),
      );
      c.header("Cache-Control", "no-store");
      return c.json({ accepted: true as const }, 200);
    },
  );

  router.openapi(
    {
      ...resetPasswordRoute,
      middleware: [
        checkOrigin,
        runtime.publicSensitiveRateLimit,
        audit("auth:password:reset", { failClosedRequestFields: ["token", "newPassword"] }),
      ],
    },
    async (c) => {
      await runtime.sessionGovernance.resetPassword(c.req.valid("json"));
      c.header("Cache-Control", "no-store");
      return c.json({ accepted: true as const }, 200);
    },
  );

  return router;
}
