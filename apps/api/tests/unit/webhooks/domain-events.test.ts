import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createApiTranslator } from "../../../src/lib/http/i18n";
import { logger } from "../../../src/lib/infra/observability";
import {
  createDomainEventBus,
  defineDomainEvent,
  DomainEventRegistry,
} from "../../../src/modules/domain-events";
import { coreDomainEvents } from "../../../src/modules/domain-events/core";

const custom = defineDomainEvent({
  type: "sample.changed",
  group: "sample",
  labelKey: "domainEvents.user.updated.label",
  descriptionKey: "domainEvents.user.updated.description",
  payloadSchema: z.strictObject({ id: z.string().trim() }),
});

describe("Domain Events", () => {
  it("registers translated core events without exposing private alerts to webhooks", () => {
    const registry = new DomainEventRegistry(coreDomainEvents);
    expect(registry.list().filter((event) => event.webhookSubscribable !== false)).toHaveLength(13);
    expect(registry.get("job.failed")?.webhookSubscribable).toBe(false);
    expect(registry.get("export.completed")?.webhookSubscribable).toBe(false);
    expect(registry.get("export.failed")?.webhookSubscribable).toBe(false);
    for (const locale of ["zh-CN", "en-US", "ja-JP"] as const) {
      const t = createApiTranslator(locale);
      for (const { labelKey, descriptionKey } of coreDomainEvents) {
        expect(t.has(labelKey)).toBe(true);
        expect(t.has(descriptionKey)).toBe(true);
      }
    }
    registry.register(custom);
    expect(registry.get(custom.type)).toBe(custom);
    expect(() => registry.register(custom)).toThrow(/Duplicate/);
    for (const type of ["webhook.test", "bad", "sample.", "sample..bar", "sample.Upper"]) {
      expect(() => registry.register({ ...custom, type })).toThrow(/Invalid/);
    }
  });
  it("accepts only per-User status payloads", () => {
    const schema = new DomainEventRegistry(coreDomainEvents).get(
      "user.status_changed",
    )!.payloadSchema;
    expect(schema.safeParse({ id: "u", username: "name", banned: true }).success).toBe(true);
    expect(schema.safeParse({ userIds: ["u"], banned: true, updatedCount: 1 }).success).toBe(false);
  });
  it("isolates sync and async failures, awaits siblings, and passes parsed data", async () => {
    const log = vi.spyOn(logger, "error").mockImplementation(() => {});
    try {
      const bus = createDomainEventBus([custom]);
      const done = Promise.withResolvers<void>();
      const received = vi.fn();
      bus.subscribe("sync", () => {
        throw new Error("sync");
      });
      bus.subscribe("async", async () => {
        throw new Error("async");
      });
      bus.subscribe("receiver", async (event, data) => {
        await done.promise;
        received(event.type, data);
      });
      const published = bus.publish(custom.type, { id: " parsed " });
      done.resolve();
      await published;
      expect(received).toHaveBeenCalledWith(custom.type, { id: "parsed" });
      expect(log).toHaveBeenCalledTimes(2);
      await bus.publish("unknown.event", {});
      const dynamic: string = custom.type;
      await bus.publish(dynamic, { id: 42 });
      expect(received).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledTimes(4);
    } finally {
      log.mockRestore();
    }
  });
});
