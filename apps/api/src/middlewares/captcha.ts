import { ERROR_CODES } from "@tenson/shared";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { Redis } from "ioredis";
import { z } from "zod";

import { DomainError } from "../lib/errors";
import { type AppBindings, resolveRequestClientIp } from "../lib/http/openapi";
import { verifyAltchaProof } from "./altcha";

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TURNSTILE_VERIFY_TIMEOUT_MS = 5_000;
const TURNSTILE_MAX_RESPONSE_LENGTH = 2048;
const verifiedResponseSchema = z.object({ success: z.literal(true) });

export type CaptchaConfig =
  | {
      provider: "cloudflare-turnstile";
      secretKey: string;
      siteVerifyURLOverride?: string;
    }
  | {
      provider: "altcha";
      hmacKey: string;
    };

type CaptchaFailureReason = "CAPTCHA_REQUIRED" | "CAPTCHA_VERIFICATION_FAILED";
type OnCaptchaFailure = (c: Context<AppBindings>, reason: CaptchaFailureReason) => Promise<void>;

async function verifyTurnstile(
  c: Context<AppBindings>,
  url: string,
  secret: string,
  token: string,
) {
  const body = new URLSearchParams({ secret, response: token });
  const ip = resolveRequestClientIp(c);
  if (ip) {
    body.set("remoteip", ip);
  }
  const response = await fetch(url, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(TURNSTILE_VERIFY_TIMEOUT_MS)]),
  });
  return response.ok && verifiedResponseSchema.safeParse(await response.json()).success;
}

export function createCaptchaMiddleware(
  redis: Redis,
  config?: CaptchaConfig | null,
  onFailure?: OnCaptchaFailure,
) {
  return createMiddleware<AppBindings>(async (c, next) => {
    if (config) {
      const token = c.req.header("x-captcha-response");
      const verified =
        token &&
        token.length <= TURNSTILE_MAX_RESPONSE_LENGTH &&
        (await (
          config.provider === "altcha"
            ? verifyAltchaProof(redis, config.hmacKey, token)
            : verifyTurnstile(
                c,
                config.siteVerifyURLOverride ?? TURNSTILE_VERIFY_URL,
                config.secretKey,
                token,
              )
        ).catch(() => false));
      if (!verified) {
        await onFailure?.(c, token ? "CAPTCHA_VERIFICATION_FAILED" : "CAPTCHA_REQUIRED");
        throw new DomainError(400, ERROR_CODES.BAD_REQUEST, "errors.captchaFailed");
      }
    }
    await next();
  });
}
