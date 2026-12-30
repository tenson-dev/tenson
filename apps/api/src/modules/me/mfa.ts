import { createRoute, z } from "@hono/zod-openapi";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext } from "../../middlewares/auth";
import {
  mfaCurrentPasswordBodySchema,
  mfaPasskeyItemSchema,
  mfaStatusResponseSchema,
  passkeyRegistrationOptionsResponseSchema,
  passkeyRegistrationVerifyBodySchema,
  passkeyRegistrationVerifyResponseSchema,
  passkeyRenameBodySchema,
  recoveryCodesResponseSchema,
  totpSetupResponseSchema,
  totpVerifyBodySchema,
  totpVerifyResponseSchema,
} from "../sessions/mfa/schema";

const passkeyIdParamSchema = z.object({ id: z.string().min(1) });

const getMfaStatusRoute = createRoute({
  method: "get",
  path: "/api/me/mfa",
  tags: ["Auth"],
  summary: "Get MFA status",
  description: "Get the current User's MFA policy and enrolled factors",
  responses: {
    200: jsonResponse("Current MFA status", mfaStatusResponseSchema),
    ...errorResponses(401, 403),
  },
});

const startTotpSetupRoute = createRoute({
  method: "post",
  path: "/api/me/mfa/totp/setup",
  tags: ["Auth"],
  summary: "Setup TOTP",
  description: "Generate a new TOTP secret and otpauth URI for the current User",
  request: { body: requiredJsonBody(mfaCurrentPasswordBodySchema) },
  responses: {
    200: jsonResponse("Pending TOTP setup secret and otpauth URI", totpSetupResponseSchema),
    ...errorResponses(400, 401, 403, 409, 429),
  },
});

const verifyTotpSetupRoute = createRoute({
  method: "post",
  path: "/api/me/mfa/totp/verify",
  tags: ["Auth"],
  summary: "Verify TOTP",
  description: "Verify a TOTP code to activate authenticator MFA",
  request: { body: requiredJsonBody(totpVerifyBodySchema) },
  responses: {
    200: jsonResponse(
      "TOTP activated with optional initial Recovery Codes",
      totpVerifyResponseSchema,
    ),
    ...errorResponses(400, 401, 403, 409, 429),
  },
});

const disableTotpRoute = createRoute({
  method: "post",
  path: "/api/me/mfa/totp/disable",
  tags: ["Auth"],
  summary: "Disable TOTP",
  description: "Disable TOTP authenticator MFA after password confirmation",
  request: { body: requiredJsonBody(mfaCurrentPasswordBodySchema) },
  responses: {
    200: jsonResponse("TOTP disabled", z.object({ disabled: z.literal(true) })),
    ...errorResponses(400, 401, 403, 429),
  },
});

const startPasskeyRegistrationRoute = createRoute({
  method: "post",
  path: "/api/me/mfa/webauthn/register/options",
  tags: ["Auth"],
  summary: "Start passkey registration",
  description: "Generate WebAuthn registration options for a new Passkey",
  request: { body: requiredJsonBody(mfaCurrentPasswordBodySchema) },
  responses: {
    200: jsonResponse("WebAuthn registration options", passkeyRegistrationOptionsResponseSchema),
    ...errorResponses(400, 401, 403, 429),
  },
});

const verifyPasskeyRegistrationRoute = createRoute({
  method: "post",
  path: "/api/me/mfa/webauthn/register/verify",
  tags: ["Auth"],
  summary: "Verify passkey registration",
  description: "Verify and persist a newly registered Passkey",
  request: { body: requiredJsonBody(passkeyRegistrationVerifyBodySchema) },
  responses: {
    200: jsonResponse("Passkey registered", passkeyRegistrationVerifyResponseSchema),
    ...errorResponses(400, 401, 403, 409, 429),
  },
});

const renamePasskeyRoute = createRoute({
  method: "patch",
  path: "/api/me/mfa/webauthn/{id}",
  tags: ["Auth"],
  summary: "Rename passkey",
  request: {
    params: passkeyIdParamSchema,
    body: requiredJsonBody(passkeyRenameBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Passkey", mfaPasskeyItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const deletePasskeyRoute = createRoute({
  method: "post",
  path: "/api/me/mfa/webauthn/{id}/delete",
  tags: ["Auth"],
  summary: "Delete passkey",
  description: "Delete an enrolled Passkey after password confirmation",
  request: {
    params: passkeyIdParamSchema,
    body: requiredJsonBody(mfaCurrentPasswordBodySchema),
  },
  responses: {
    200: jsonResponse("Passkey deleted", z.object({ deleted: z.literal(true) })),
    ...errorResponses(400, 401, 403, 404, 429),
  },
});

const regenerateRecoveryCodesRoute = createRoute({
  method: "post",
  path: "/api/me/mfa/recovery-codes/regenerate",
  tags: ["Auth"],
  summary: "Regenerate recovery codes",
  description: "Regenerate one-time MFA Recovery Codes after password confirmation",
  request: { body: requiredJsonBody(mfaCurrentPasswordBodySchema) },
  responses: {
    200: jsonResponse("Fresh one-time Recovery Codes", recoveryCodesResponseSchema),
    ...errorResponses(400, 401, 403, 429),
  },
});

export const meMfaRouteContracts = [
  getMfaStatusRoute,
  startTotpSetupRoute,
  verifyTotpSetupRoute,
  disableTotpRoute,
  startPasskeyRegistrationRoute,
  verifyPasskeyRegistrationRoute,
  renamePasskeyRoute,
  deletePasskeyRoute,
  regenerateRecoveryCodesRoute,
];

export function createMeMfaRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const { mfa } = runtime.sessionGovernance;

  router.openapi(
    {
      ...getMfaStatusRoute,
      middleware: runtime.protect({ allowMfaSetup: true, blockImpersonation: true }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(await mfa.getOwnMfaStatus(requireAuthContext(c).userId), 200);
    },
  );

  router.openapi(
    {
      ...startTotpSetupRoute,
      middleware: runtime.protect({
        allowMfaSetup: true,
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: { action: "me:mfa:totp-setup", failClosedRequestFields: ["currentPassword"] },
      }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await mfa.startTotpSetup(requireAuthContext(c), c.req.valid("json").currentPassword),
        200,
      );
    },
  );

  router.openapi(
    {
      ...verifyTotpSetupRoute,
      middleware: runtime.protect({
        allowMfaSetup: true,
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: { action: "me:mfa:totp-enable", failClosedRequestFields: ["code"] },
      }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await mfa.verifyTotpSetup(requireAuthContext(c).userId, c.req.valid("json").code),
        200,
      );
    },
  );

  router.openapi(
    {
      ...disableTotpRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: { action: "me:mfa:totp-disable", failClosedRequestFields: ["currentPassword"] },
      }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await mfa.disableTotp(requireAuthContext(c), c.req.valid("json").currentPassword),
        200,
      );
    },
  );

  router.openapi(
    {
      ...startPasskeyRegistrationRoute,
      middleware: runtime.protect({
        allowMfaSetup: true,
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: {
          action: "me:mfa:passkey-register-options",
          failClosedRequestFields: ["currentPassword"],
        },
      }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await mfa.startPasskeyRegistration(
          requireAuthContext(c),
          c.req.valid("json").currentPassword,
        ),
        200,
      );
    },
  );

  router.openapi(
    {
      ...verifyPasskeyRegistrationRoute,
      middleware: runtime.protect({
        allowMfaSetup: true,
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: { action: "me:mfa:passkey-register", failClosedRequestFields: ["response"] },
      }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await mfa.verifyPasskeyRegistration(requireAuthContext(c).userId, c.req.valid("json")),
        200,
      );
    },
  );

  router.openapi(
    {
      ...renamePasskeyRoute,
      middleware: runtime.protect({ blockImpersonation: true, audit: "me:mfa:passkey-rename" }),
    },
    async (c) => {
      return c.json(
        await mfa.renamePasskey(
          requireAuthContext(c).userId,
          c.req.valid("param").id,
          c.req.valid("json").name,
        ),
        200,
      );
    },
  );

  router.openapi(
    {
      ...deletePasskeyRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: { action: "me:mfa:passkey-delete", failClosedRequestFields: ["currentPassword"] },
      }),
    },
    async (c) => {
      return c.json(
        await mfa.deletePasskey(
          requireAuthContext(c),
          c.req.valid("param").id,
          c.req.valid("json").currentPassword,
        ),
        200,
      );
    },
  );

  router.openapi(
    {
      ...regenerateRecoveryCodesRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: {
          action: "me:mfa:recovery-codes-regenerate",
          failClosedRequestFields: ["currentPassword"],
        },
      }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await mfa.regenerateRecoveryCodes(
          requireAuthContext(c),
          c.req.valid("json").currentPassword,
        ),
        200,
      );
    },
  );

  return router;
}
