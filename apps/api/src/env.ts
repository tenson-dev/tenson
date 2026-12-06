import { findInvalidTrustedProxyCidrs } from "@workspace/auth/server";
import {
  createFieldCryptoKeyRing,
  type FieldCryptoKeyRing,
  parseLegacyEncryptionKeys,
} from "@workspace/db";
import { z } from "zod";

const DEV_PLACEHOLDER_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const DEV_PLACEHOLDER_AUTH_SECRET = "replace_with_at_least_32_chars_random_secret_dev_only";
const HEX_64_PATTERN = /^[0-9a-fA-F]{64}$/;

function createBooleanStringSchema(defaultValue: boolean) {
  return z
    .union([z.boolean(), z.string()])
    .transform((value) => {
      if (typeof value === "boolean") return value;
      return value.toLowerCase() === "true" || value === "1";
    })
    .default(defaultValue);
}

const booleanTrueDefaultSchema = createBooleanStringSchema(true);
const booleanFalseDefaultSchema = createBooleanStringSchema(false);

function emptyStringToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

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
      .regex(HEX_64_PATTERN, "FIELD_ENCRYPTION_KEY must be a 64-character hex string"),
    FIELD_ENCRYPTION_KEY_VERSION: z
      .string()
      .regex(/^v[1-9]\d*$/, "FIELD_ENCRYPTION_KEY_VERSION must match v<N> (e.g. v1)")
      .default("v1"),
    FIELD_ENCRYPTION_LEGACY_KEYS: z.string().optional().default(""),
    BLIND_INDEX_KEY: z
      .string()
      .refine(
        (value) => value.trim().length === 0 || HEX_64_PATTERN.test(value.trim()),
        "BLIND_INDEX_KEY must be empty or a 64-character hex string",
      )
      .optional()
      .default(""),

    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: booleanTrueDefaultSchema,

    CAPTCHA_PROVIDER: z.enum(["none", "turnstile", "altcha"]).default("turnstile"),
    TURNSTILE_SECRET_KEY: z.string().optional().default(""),
    TURNSTILE_SITE_KEY: z.string().optional().default(""),
    ALTCHA_HMAC_KEY: z.string().optional().default(""),
    TRUSTED_PROXIES: z.string().optional().default(""),

    MAIL_PROVIDER: z.preprocess(
      emptyStringToUndefined,
      z.enum(["none", "resend", "smtp"]).default("none"),
    ),
    MAIL_FROM: z.string().trim().optional().default(""),
    RESEND_API_KEY: z.string().trim().optional().default(""),
    SMTP_HOST: z.string().trim().optional().default(""),
    SMTP_PORT: z.preprocess(
      emptyStringToUndefined,
      z.coerce.number().int().min(1).max(65535).default(587),
    ),
    SMTP_SECURE: booleanFalseDefaultSchema,
    SMTP_USER: z.string().trim().optional().default(""),
    SMTP_PASS: z.string().optional().default(""),
    JOB_ALERT_EMAIL_TO: z.string().trim().optional().default(""),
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

    let parsedLegacyKeys: Record<string, string> = {};
    if (data.FIELD_ENCRYPTION_LEGACY_KEYS.trim().length > 0) {
      try {
        parsedLegacyKeys = parseLegacyEncryptionKeys(data.FIELD_ENCRYPTION_LEGACY_KEYS);
        if (data.FIELD_ENCRYPTION_KEY_VERSION in parsedLegacyKeys) {
          ctx.addIssue({
            code: "custom",
            path: ["FIELD_ENCRYPTION_LEGACY_KEYS"],
            message: `Legacy keys must not redeclare active FIELD_ENCRYPTION_KEY_VERSION (${data.FIELD_ENCRYPTION_KEY_VERSION})`,
          });
        }
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          path: ["FIELD_ENCRYPTION_LEGACY_KEYS"],
          message: error instanceof Error ? error.message : "Invalid FIELD_ENCRYPTION_LEGACY_KEYS",
        });
      }
    }

    const hasKeyRotation =
      data.FIELD_ENCRYPTION_KEY_VERSION !== "v1" || Object.keys(parsedLegacyKeys).length > 0;
    if (hasKeyRotation && data.BLIND_INDEX_KEY.trim().length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["BLIND_INDEX_KEY"],
        message:
          "BLIND_INDEX_KEY is required when rotating FIELD_ENCRYPTION_KEY so existing blind-index lookups remain valid",
      });
    }

    if (data.NODE_ENV === "production") {
      if (data.FIELD_ENCRYPTION_KEY.toLowerCase() === DEV_PLACEHOLDER_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["FIELD_ENCRYPTION_KEY"],
          message: "FIELD_ENCRYPTION_KEY must not use the example placeholder in production",
        });
      }
      if (
        Object.values(parsedLegacyKeys).some(
          (keyHex) => keyHex.toLowerCase() === DEV_PLACEHOLDER_ENCRYPTION_KEY,
        )
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["FIELD_ENCRYPTION_LEGACY_KEYS"],
          message:
            "FIELD_ENCRYPTION_LEGACY_KEYS must not use the example placeholder in production",
        });
      }
      if (data.BETTER_AUTH_SECRET === DEV_PLACEHOLDER_AUTH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["BETTER_AUTH_SECRET"],
          message: "BETTER_AUTH_SECRET must not use the example placeholder in production",
        });
      }
      if (data.BLIND_INDEX_KEY.trim().length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["BLIND_INDEX_KEY"],
          message:
            "BLIND_INDEX_KEY is required in production to keep blind indexes decoupled from key rotation",
        });
      } else if (data.BLIND_INDEX_KEY.trim().toLowerCase() === DEV_PLACEHOLDER_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["BLIND_INDEX_KEY"],
          message: "BLIND_INDEX_KEY must not use the example placeholder in production",
        });
      }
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

export function createFieldCryptoKeyRingFromEnv(
  env: Pick<
    ApiEnv,
    | "FIELD_ENCRYPTION_KEY"
    | "FIELD_ENCRYPTION_KEY_VERSION"
    | "FIELD_ENCRYPTION_LEGACY_KEYS"
    | "BLIND_INDEX_KEY"
  >,
): FieldCryptoKeyRing {
  return createFieldCryptoKeyRing({
    primaryVersion: env.FIELD_ENCRYPTION_KEY_VERSION,
    primaryKeyHex: env.FIELD_ENCRYPTION_KEY,
    legacyKeys: parseLegacyEncryptionKeys(env.FIELD_ENCRYPTION_LEGACY_KEYS),
    blindIndexKeyHex: env.BLIND_INDEX_KEY || undefined,
  });
}

export function resolveFieldCryptoKeyRing(override?: FieldCryptoKeyRing): FieldCryptoKeyRing {
  if (override) {
    return override;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("fieldCryptoKeyRing is required when NODE_ENV=production");
  }
  return createFieldCryptoKeyRing({
    primaryVersion: "v1",
    primaryKeyHex: DEV_PLACEHOLDER_ENCRYPTION_KEY,
  });
}
