import { systemSettings, webhookAlertSettings } from "@tenson/shared/settings";
import { describe, expect, it } from "vitest";

import { healthStatus } from "../../../src/modules/webhooks/health";
import {
  batchReplayBodySchema,
  listWebhookDeliveriesQuerySchema,
} from "../../../src/modules/webhooks/schema";

describe("Outbound Webhook operations", () => {
  it("requires one selection, defaults to dead letters and caps selected deliveries", () => {
    expect(batchReplayBodySchema.parse({ filters: {} })).toEqual({
      filters: { status: "dead_letter" },
      dryRun: false,
      excludeAlreadyReplayed: true,
    });
    const deliveryIds = Array.from({ length: 500 }, (_, i) => String(i));
    expect(batchReplayBodySchema.safeParse({ deliveryIds }).success).toBe(true);
    for (const invalid of [
      {},
      { deliveryIds: [] },
      { deliveryIds: [...deliveryIds, "501"] },
      { filters: { status: "succeeded" } },
      { filters: {}, deliveryIds },
    ])
      expect(batchReplayBodySchema.safeParse(invalid).success).toBe(false);
  });
  it("validates instants consistently across list and batch filters", () => {
    const range = { createdFrom: "2026-12-25T17:00:01+08:00", createdTo: "2026-12-25T09:00:00Z" };
    for (const filters of [range, { createdFrom: "invalid" }]) {
      expect(listWebhookDeliveriesQuerySchema.safeParse(filters).success).toBe(false);
      expect(batchReplayBodySchema.safeParse({ filters }).success).toBe(false);
    }
    expect(
      batchReplayBodySchema.safeParse({
        filters: { ...range, createdTo: "2026-12-25T09:00:01Z", status: "failed" },
      }).success,
    ).toBe(true);
  });
  it("uses strict-db settings with positive windows and a bounded percentage", () => {
    expect(Object.values(webhookAlertSettings).map((s) => s.defaultValue)).toEqual([60, 50, 5, 60]);
    for (const setting of Object.values(webhookAlertSettings)) {
      expect(systemSettings.get(setting.key)?.readPolicy).toBe("strict-db");
      expect(setting.parseStored("-1").success).toBe(false);
    }
    expect(webhookAlertSettings.failureRateThreshold.parseStored("101").success).toBe(false);
    expect(webhookAlertSettings.cooldownMinutes.parseStored("0").success).toBe(false);
  });
  it.each([
    [0, 0, "healthy"],
    [10, 0, "healthy"],
    [4, 4, "degraded"],
    [6, 3, "degraded"],
    [5, 3, "unhealthy"],
  ] as const)("classifies %i outcomes with %i dead letters", (total, failed, status) => {
    expect(healthStatus(total, failed, 5, 50)).toBe(status);
  });
});
