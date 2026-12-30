import { createRoute, z } from "@hono/zod-openapi";
import { validationMessage } from "@tenson/shared";
import { ERROR_CODES, newPasswordInputSchema } from "@tenson/shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

import { DomainError } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/http/i18n";
import {
  errorResponses,
  appendSetCookies,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
  resolveRequestClientIp,
  type AppBindings,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { altchaChallengeSchema, issueAltchaChallenge } from "../../middlewares/altcha";
import { createAuditMiddlewareFactory } from "../../middlewares/audit";
import { type CaptchaConfig, createCaptchaMiddleware } from "../../middlewares/captcha";
import { usernameFieldSchema } from "../users/schema";
import { LoginLockedError } from "./authentication";
import {
  mfaLoginChallengeResponseSchema,
  mfaLoginVerifyBodySchema,
  mfaMethodSchema,
} from "./mfa/schema";
import { currentSessionResponseSchema } from "./schema";

const loginUsernameSchema = z.object({ username: usernameFieldSchema });

const signInBodySchema = loginUsernameSchema
  .extend({ password: z.string().min(1) })
  .strict()
  .openapi("SignInRequest");

const signInAuthenticatedResponseSchema = currentSessionResponseSchema.pick({
  userId: true,
  username: true,
  name: true,
});

const signInMfaRequiredResponseSchema = z.object({
  mfaRequired: z.literal(true),
  methods: z.array(mfaMethodSchema).min(1),
});

const signInResponseSchema = z
  .union([signInAuthenticatedResponseSchema, signInMfaRequiredResponseSchema])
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
  summary: "Sign in",
  description: "Sign in a User with credentials and issue a Session Cookie",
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
  summary: "Sign out",
  description: "Revoke the current Session and clear its Cookie",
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
  summary: "Request password reset",
  description: "Request a password reset email",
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
  summary: "Reset password",
  description: "Consume a password reset credential and revoke existing Sessions",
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
  summary: "Get ALTCHA challenge",
  description: "Issue a short-lived ALTCHA challenge",
  responses: {
    200: jsonResponse("Signed proof-of-work challenge", altchaChallengeSchema),
    ...errorResponses(404, 429, 503),
  },
});

const getMfaChallengeRoute = createRoute({
  method: "get",
  path: "/api/auth/mfa/challenge",
  tags: ["Auth"],
  summary: "Get MFA challenge",
  description: "Inspect the current pending MFA login challenge",
  responses: {
    200: jsonResponse("Pending MFA login challenge metadata", mfaLoginChallengeResponseSchema),
    ...errorResponses(401, 429),
  },
});

const mfaWebAuthnOptionsRoute = createRoute({
  method: "post",
  path: "/api/auth/mfa/webauthn/options",
  tags: ["Auth"],
  summary: "Get WebAuthn login options",
  description: "Generate WebAuthn authentication options for a pending MFA login challenge",
  responses: {
    200: jsonResponse("PublicKeyCredentialRequestOptions JSON", z.record(z.string(), z.unknown())),
    ...errorResponses(400, 401, 403, 429),
  },
});

const verifyMfaLoginRoute = createRoute({
  method: "post",
  path: "/api/auth/mfa/verify",
  tags: ["Auth"],
  summary: "Verify MFA login",
  description: "Verify a second factor (TOTP, Passkey, or Recovery Code) to issue a Session",
  request: {
    body: requiredJsonBody(mfaLoginVerifyBodySchema),
  },
  responses: {
    200: {
      description: "MFA verified and full Session Cookie issued",
      content: { "application/json": { schema: signInAuthenticatedResponseSchema } },
      headers: sessionCookieHeaders,
    },
    ...errorResponses(400, 401, 403, 503),
    429: rateLimitResponse,
  },
});

export const credentialAuthRouteContracts = [
  altchaChallengeRoute,
  signInRoute,
  signOutRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  getMfaChallengeRoute,
  mfaWebAuthnOptionsRoute,
  verifyMfaLoginRoute,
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
      const result = await runtime.sessionGovernance.signIn({
        ...getLoginAttempt(c, username),
        password,
      });
      appendSetCookies(c, result.setCookies);
      c.header("Cache-Control", "no-store");
      if (result.mfaRequired) {
        return c.json({ mfaRequired: true as const, methods: result.methods }, 200);
      }
      return c.json(
        { userId: result.user.id, username: result.user.username, name: result.user.name },
        200,
      );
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
      if (!runtime.mailConfigured)
        throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.mailUnavailable");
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

  router.openapi({ ...getMfaChallengeRoute, middleware: [runtime.publicRateLimit] }, async (c) => {
    const result = await runtime.sessionGovernance.mfa.getLoginMfaChallenge(c.req.raw.headers);
    c.header("Cache-Control", "no-store");
    return c.json(result, 200);
  });

  router.openapi(
    { ...mfaWebAuthnOptionsRoute, middleware: [checkOrigin, runtime.publicRateLimit] },
    async (c) => {
      const result = await runtime.sessionGovernance.mfa.startLoginPasskeyOptions(
        c.req.raw.headers,
      );
      c.header("Cache-Control", "no-store");
      return c.json(result, 200);
    },
  );

  router.openapi(
    { ...verifyMfaLoginRoute, middleware: [checkOrigin, runtime.loginRateLimit] },
    async (c) => {
      const result = await runtime.sessionGovernance.mfa.verifyLoginMfa(
        c.req.raw.headers,
        c.req.valid("json"),
        {
          ip: resolveRequestClientIp(c),
          userAgent: c.req.header("user-agent") ?? null,
        },
      );
      appendSetCookies(c, result.setCookies);
      c.header("Cache-Control", "no-store");
      return c.json(
        { userId: result.user.id, username: result.user.username, name: result.user.name },
        200,
      );
    },
  );

  return router;
}
