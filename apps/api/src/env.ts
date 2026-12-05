import { findInvalidTrustedProxyCidrs } from "@workspace/auth/server";
import { z } from "zod";

const booleanStringSchema = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === "boolean") return value;
    return value.toLowerCase() === "true" || value === "1";
  })
  .default(true);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_URL: z.url().default("http://localhost:3000"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),

    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),

    BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
    BETTER_AUTH_URL: z.url(),
    FIELD_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, "FIELD_ENCRYPTION_KEY must be a 64-character hex string"),

    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: booleanStringSchema,

    CAPTCHA_PROVIDER: z.enum(["none", "turnstile", "altcha"]).default("turnstile"),
    TURNSTILE_SECRET_KEY: z.string().optional().default(""),
    TURNSTILE_SITE_KEY: z.string().optional().default(""),
    ALTCHA_HMAC_KEY: z.string().optional().default(""),
    TRUSTED_PROXIES: z.string().optional().default(""),
  })
  .superRefine((data, ctx) => {
    const trustedProxies = data.TRUSTED_PROXIES.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const invalidCidrs = findInvalidTrustedProxyCidrs(trustedProxies);
    if (invalidCidrs.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXIES"],
        message: `Invalid IP/CIDR entries: ${invalidCidrs.join(", ")}`,
      });
    }

    if (data.CAPTCHA_PROVIDER === "altcha") {
      ctx.addIssue({
        code: "custom",
        path: ["CAPTCHA_PROVIDER"],
        message:
          "CAPTCHA_PROVIDER=altcha is reserved for intranet self-hosted deployments and requires registering an ALTCHA verifier before enabling",
      });
    }

    if (
      data.NODE_ENV === "production" &&
      data.CAPTCHA_PROVIDER === "turnstile" &&
      data.TURNSTILE_SECRET_KEY.trim().length === 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["TURNSTILE_SECRET_KEY"],
        message:
          "TURNSTILE_SECRET_KEY is required in production when CAPTCHA_PROVIDER=turnstile (set CAPTCHA_PROVIDER=none to explicitly disable)",
      });
    }
  });

export type ApiEnv = z.infer<typeof envSchema>;

export function parseEnv(raw: Record<string, string | undefined>): ApiEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid API environment configuration: ${issues}`);
  }
  return result.data;
}
