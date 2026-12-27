import { z } from "zod";

// Validate inside the MFA flow so a malformed assertion counts as a failed login attempt.
const encoded = z.base64url().min(1);
const credential = z.object({
  id: encoded,
  rawId: encoded,
  type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
});

export const registrationResponseSchema = credential.extend({
  response: z.object({
    clientDataJSON: encoded,
    attestationObject: encoded,
    authenticatorData: encoded.optional(),
    transports: z.array(z.string()).optional(),
    publicKeyAlgorithm: z.int().optional(),
    publicKey: encoded.optional(),
  }),
});

export const authenticationResponseSchema = credential.extend({
  response: z.object({
    clientDataJSON: encoded,
    authenticatorData: encoded,
    signature: encoded,
    userHandle: z.base64url().optional(),
  }),
});
