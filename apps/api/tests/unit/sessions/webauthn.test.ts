import { SimpleWebAuthnError, verifyRegistrationResponse } from "@simplewebauthn/server";
import { assert, expect, it, vi } from "vitest";

import { logger } from "../../../src/lib/infra/observability";
import {
  resolveWebAuthnRp,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
} from "../../../src/modules/sessions/mfa/crypto";
import {
  authenticationResponseSchema,
  registrationResponseSchema,
} from "../../../src/modules/sessions/mfa/webauthn";
import { createSoftwarePasskey } from "../../support/webauthn";

vi.mock(import("@simplewebauthn/server"), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, verifyRegistrationResponse: vi.fn(original.verifyRegistrationResponse) };
});

const origin = "https://example.com";
const rp = resolveWebAuthnRp(origin);
const passkey = createSoftwarePasskey(rp.rpID, origin);
const registration = passkey.createRegistrationResponse("register");
const assertion = passkey.createAuthenticationResponse("login", 1);

it("validates both WebAuthn ceremonies and supplies empty extension results when omitted", async () => {
  const response = registrationResponseSchema.parse({
    ...registration,
    clientExtensionResults: undefined,
    authenticatorAttachment: "platform",
  });
  expect(response.clientExtensionResults).toEqual({});
  const stored = await verifyPasskeyRegistration(rp, "register", response);
  assert.isNotNull(stored);
  const verified = await verifyPasskeyAuthentication(
    rp,
    "login",
    stored,
    authenticationResponseSchema.parse(assertion),
  );
  expect(verified?.newCounter).toBe(1);
});

it.each([
  { id: "" },
  { rawId: 12 },
  { type: "password" },
  { response: [] },
  { response: null },
  { authenticatorAttachment: "usb" },
  { clientExtensionResults: [] },
])("rejects invalid credential envelope fields %j", (patch) => {
  expect(registrationResponseSchema.safeParse({ ...registration, ...patch }).success).toBe(false);
  expect(authenticationResponseSchema.safeParse({ ...assertion, ...patch }).success).toBe(false);
});

it("requires the ceremony-specific response fields", () => {
  expect(registrationResponseSchema.safeParse(assertion).success).toBe(false);
  expect(authenticationResponseSchema.safeParse(registration).success).toBe(false);
  expect(
    authenticationResponseSchema.safeParse({
      ...assertion,
      response: { ...assertion.response, signature: 1 },
    }).success,
  ).toBe(false);
});

it("keeps unexpected verifier errors private and distinguishes typed verification failures", async () => {
  using warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  const verify = () =>
    verifyPasskeyRegistration(rp, "register", registrationResponseSchema.parse(registration));
  vi.mocked(verifyRegistrationResponse).mockRejectedValueOnce(
    new SimpleWebAuthnError({ code: "UNEXPECTED_ORIGIN", message: "sensitive" }),
  );
  await expect(verify()).resolves.toBeNull();
  expect(warn).not.toHaveBeenCalled();
  vi.mocked(verifyRegistrationResponse).mockRejectedValueOnce(new TypeError("sensitive"));
  await expect(verify()).resolves.toBeNull();
  expect(warn).toHaveBeenCalledWith(
    { scope: "mfa:webauthn", operation: "registration" },
    expect.any(String),
  );
  expect(JSON.stringify(warn.mock.calls)).not.toContain("sensitive");
});
