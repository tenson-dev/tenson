import {
  isBlockedIpAddress,
  resolveSafeNetworkTarget,
  type ValidatedNetworkTarget,
} from "../../lib/infra/ssrf";

export { isBlockedIpAddress };

export interface WebhookUrlValidationOptions {
  readonly allowPrivateTargets?: boolean;
  readonly lookup?: (hostname: string) => Promise<ReadonlyArray<{ address: string }>>;
}

export type ValidatedWebhookTarget = ValidatedNetworkTarget;

/**
 * Validates that a Webhook destination URL uses HTTP(S) without embedded credentials and
 * resolves exclusively to non-blocked IP addresses, returning the pinned address for socket dial.
 */
export async function resolveSafeWebhookTarget(
  rawUrl: string,
  options?: WebhookUrlValidationOptions,
): Promise<ValidatedWebhookTarget> {
  return resolveSafeNetworkTarget(rawUrl, {
    ...options,
    invalidUrlErrorKey: "errors.webhookUrlInvalid",
    blockedUrlErrorKey: "errors.webhookUrlBlocked",
  });
}

export async function assertSafeWebhookUrl(
  rawUrl: string,
  options?: WebhookUrlValidationOptions,
): Promise<URL> {
  const target = await resolveSafeWebhookTarget(rawUrl, options);
  return target.url;
}
