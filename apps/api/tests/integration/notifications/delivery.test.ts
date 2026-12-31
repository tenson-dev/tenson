import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { defineDomainEvent } from "../../../src/modules/domain-events";
import { defineNotification, defineNotificationTopic } from "../../../src/modules/notifications";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";

const changed = defineDomainEvent({
  type: "sample.changed",
  group: "sample",
  labelKey: "sample.title",
  descriptionKey: "sample.description",
  webhookSubscribable: false,
  payloadSchema: z.strictObject({ users: z.array(z.string()), message: z.string() }),
});
const topic = defineNotificationTopic({
  key: "sample.changes",
  group: "sample",
  labelKey: "sample.title",
  descriptionKey: "sample.description",
  defaultChannels: ["sample"],
});
const definition = defineNotification({
  event: changed,
  topicKey: topic.key,
  severity: "info",
  recipients: ({ users }) => users,
  cancellationKey: () => "sample:one",
  render: ({ message }) => ({ title: "Example", body: message }),
});

describe("Notification Delivery", () => {
  let h: ApiTestHarness;
  afterEach(async () => h?.dispose());

  it("queues only the delivery ID and cancels pending outbound messages", async () => {
    const received: string[] = [];
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [topic],
        definitions: [definition],
        channels: [
          {
            key: "sample",
            labelKey: "sample.channel",
            available: () => true,
            destination: ({ email }) => ({ address: email, masked: "a***@example.test" }),
            async send(message, signal) {
              signal.throwIfAborted();
              received.push(message.body);
              return { delivered: true };
            },
          },
        ],
      },
    });
    await h.domainEventBus.publish(changed.type, {
      users: [h.seeded!.superAdminUserId],
      message: "Private report",
    });
    const queue = h.notifications.queue.getQueue();
    const jobs = await queue.getWaiting();
    expect(jobs.map((job) => job.data)).toEqual([{ deliveryId: expect.any(String) }]);
    expect(await h.notifications.cancelPending("sample:one")).toBe(1);
    expect(await queue.getWaiting()).toHaveLength(0);
    expect(await h.notifications.cancelPending("sample:one")).toBe(0);

    await h.notifications.startWorker().waitUntilReady();
    await h.domainEventBus.publish(changed.type, {
      users: [h.seeded!.superAdminUserId],
      message: "Next report",
    });
    await waitForCondition(() => received.length > 0);
    expect(received).toEqual(["Next report"]);
  });

  it("retries outbound transport failures without recording the provider's message in Redis", async () => {
    const received: string[] = [];
    let unavailable = true;
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [topic],
        definitions: [definition],
        channels: [
          {
            key: "sample",
            labelKey: "sample.channel",
            available: () => true,
            destination: ({ email }) => ({ address: email, masked: "a***@example.test" }),
            async send(message) {
              if (unavailable) {
                unavailable = false;
                throw new Error(`Rejected ${message.address}: ${message.body}`);
              }
              received.push(message.body);
              return { delivered: true };
            },
          },
        ],
      },
    });
    await h.domainEventBus.publish(changed.type, {
      users: [h.seeded!.superAdminUserId],
      message: "Private report",
    });
    const queue = h.notifications.queue.getQueue();
    const [job] = await queue.getWaiting();
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(() => received.length === 1, 5000);
    expect(received).toEqual(["Private report"]);
    const retried = await queue.getJob(job!.id!);
    expect(JSON.stringify(retried)).not.toMatch(/Private report|admin@example.com/);
  });
});
