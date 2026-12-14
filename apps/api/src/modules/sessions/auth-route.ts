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
import { altchaChallengeSchema, issueAltchaChallenge } from "../../middlewares/altcha";
import { createAuditMiddlewareFactory } from "../../middlewares/audit";
import { type CaptchaConfig, createCaptchaMiddleware } from "../../middlewares/captcha";
import { usernameFieldSchema } from "../users/schema";
import { LoginLockedError } from "./authentication";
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
    description: "Required when a CAPTCHA provider is enabled",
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
    ...errorResponses(400, 403, 503),
    429: rateLimitResponse,
  },
});

const altchaChallengeRoute = createRoute({
  method: "get",
  path: "/api/auth/altcha/challenge",
  tags: ["Auth"],
  summary: "Issue a short-lived ALTCHA challenge",
  responses: {
    200: jsonResponse("Signed proof-of-work challenge", altchaChallengeSchema),
    ...errorResponses(404, 429, 503),
  },
});

export const credentialAuthRouteContracts = [
  altchaChallengeRoute,
  signInRoute,
  signOutRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
];

export function createCredentialAuthRoute(
  runtime: ApiRuntime,
  options: { captcha?: CaptchaConfig | null },
) {
  const router = createOpenAPIApp();
  const checkOrigin = runtime.checkSessionOrigin;
  const audit = createAuditMiddlewareFactory({ db: runtime.db });
  const verifySignInCaptcha = createCaptchaMiddleware(
    runtime.redis,
    options.captcha,
    async (c, reason) => {
      // CAPTCHA runs before credential validation. The Login Log only needs a valid username.
      const body = loginUsernameSchema.safeParse(await c.req.json<unknown>().catch(() => null));
      if (body.success) {
        await runtime.sessionGovernance.recordSignInFailure(
          getLoginAttempt(c, body.data.username),
          reason,
        );
      }
    },
  );

  router.onError((error, c) => {
    // Match schema validation errors when Hono rejects malformed JSON or its media type.
    if (error instanceof HTTPException && (error.status === 400 || error.status === 415)) {
      throw new DomainError(400, ERROR_CODES.BAD_REQUEST, "errors.invalidJson");
    }
    if (error instanceof LoginLockedError) c.header("Retry-After", String(error.retryAfter));
    throw error;
  });

  router.openapi({ ...altchaChallengeRoute, middleware: [runtime.publicRateLimit] }, async (c) => {
    if (options.captcha?.provider !== "altcha") throw DomainError.notFound("errors.notFound");
    c.header("Cache-Control", "no-store");
    return c.json(await issueAltchaChallenge(options.captcha.hmacKey), 200);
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
      return c.json({ userId: user.id, username: user.username, name: user.name }, 200);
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
        createCaptchaMiddleware(runtime.redis, options.captcha),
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
        runtime.passwordResetRateLimit,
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
