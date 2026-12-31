// @vitest-environment happy-dom
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { Route } from "@/routes/_dashboard/monitor/notifications";

import { agent, confirmAgentAction, performAgentAction } from "../../support/agent-confirmation";
import { chooseAgentFilter, renderAgentRoute } from "../../support/agent-route-harness";

const { api, server, requestPaths } = await vi.hoisted(() => import("../../support/api-server"));
const path = "/monitor/notifications";
const endpoint = "/api/monitor/notifications/deliveries";
const read = PERMISSIONS.MONITOR_NOTIFICATION_LIST;
const delivery: ApiComponents["schemas"]["NotificationDeliveryItem"] = {
  id: "delivery-1",
  topicKey: "ops.webhook_health",
  channel: "email",
  eventType: "webhook.health_degraded",
  status: "dead_letter",
  destinationMasked: "a***@example.test",
  attempts: 3,
  maxAttempts: 3,
  nextAttemptAt: null,
  deliveredAt: null,
  createdAt: "2026-08-02T12:00:00.000Z",
  replayedFromId: null,
  replayable: true,
  errorSummary: "Notification transport did not accept the message",
};
beforeEach(() => {
  server.use(
    api.get(endpoint, ({ response }) =>
      response(200).json({
        channels: [
          { key: "email", label: "Email" },
          { key: "in_app", label: "In app" },
        ],
        topics: [
          { key: "ops.webhook_health", label: "Webhook health", group: "ops" },
          { key: "approval.pending", label: "Approval pending", group: "approval" },
        ],
        eventTypes: ["webhook.health_degraded"],
        items: [
          delivery,
          { ...delivery, id: "delivery-2" },
          { ...delivery, id: "delivery-3", replayable: false },
        ],
        total: 3,
        page: 1,
        pageSize: 20,
      }),
    ),
  );
});

it("shows masked recipients and composes server-side facets without granting replay to a viewer", async () => {
  await renderAgentRoute(Route, path, [read], { locale: "en-US" });
  expect(await screen.findAllByText("a***@example.test")).toHaveLength(3);
  expect(screen.getAllByText("Webhook health")).toHaveLength(3);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(agent.snapshot().filter((item) => /replay/i.test(item.label ?? ""))).toHaveLength(0);
  await chooseAgentFilter("Status", "Dead letter", "dead_letter");
  await chooseAgentFilter("Channel", "Email", "email");
  await userEvent.click(screen.getByRole("button", { name: "Topic" }));
  expect(screen.getByRole("menu").textContent).toContain("Operations");
  await userEvent.keyboard("{Escape}");
  await chooseAgentFilter("Topic", "Webhook health", "ops.webhook_health");
  await chooseAgentFilter("Event type", "webhook.health_degraded", "webhook.health_degraded");
  await waitFor(() => {
    const url = requestPaths("GET").findLast((p) => p.startsWith(endpoint))!;
    expect(Object.fromEntries(new URL(url, location.origin).searchParams)).toMatchObject({
      page: "1",
      status: "dead_letter",
      channel: "email",
      topicKey: "ops.webhook_health",
      eventType: "webhook.health_degraded",
    });
  });
});

const operate = PERMISSIONS.MONITOR_NOTIFICATION_REPLAY;
it("names each replay by delivery and requires approval before resending one notification", async () => {
  server.use(
    api.post("/api/monitor/notifications/deliveries/{id}/replay", ({ response }) =>
      response(200).json({ id: "child" }),
    ),
  );
  await renderAgentRoute(Route, path, [read, operate], { locale: "en-US" });
  await screen.findAllByText("a***@example.test");
  const buttons = agent.snapshot().map(({ label }) => label);
  expect(buttons).toContain("Actions for delivery-1");
  expect(buttons).toContain("Actions for delivery-2");
  expect(buttons).not.toContain("Actions for delivery-3");
  await performAgentAction({ ref: "Actions for delivery-2", action: "press", args: ["Replay"] });
  await screen.findByRole("alertdialog");
  await confirmAgentAction("Confirm replay", "delivery-2", () =>
    expect(requestPaths("POST")).toEqual([]),
  );
  await waitFor(() => expect(requestPaths("POST")).toEqual([endpoint + "/delivery-2/replay"]));
});

const batchPath = "/api/monitor/notifications/deliveries/batch-replay";

it("requires confirmation before replaying just the explicitly selected IDs", async () => {
  const bodies: unknown[] = [];
  server.use(
    api.post(batchPath, async ({ request, response }) => {
      const body = await request.json();
      bodies.push(body);
      return response(200).json({ matched: 1, enqueued: 1, limit: 500 });
    }),
  );
  await renderAgentRoute(Route, path, [read, operate], { locale: "en-US" });
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select delivery delivery-2" }));
  await performAgentAction({ ref: "Replay selected", action: "press" });
  await screen.findByRole("alertdialog");
  await confirmAgentAction("Confirm replay", "1 selected", () => expect(bodies).toEqual([]));
  await waitFor(() => expect(bodies).toEqual([{ deliveryIds: ["delivery-2"], dryRun: false }]));
});

it("previews the current filter across pages, then guards the real replay", async () => {
  const bodies: unknown[] = [];
  server.use(
    api.post(batchPath, async ({ request, response }) => {
      const body = await request.json();
      bodies.push(body);
      return response(200).json({ matched: 2, enqueued: body.dryRun ? 0 : 2, limit: 500 });
    }),
  );
  await renderAgentRoute(Route, path, [read, operate], { locale: "en-US" });
  await screen.findAllByText("a***@example.test");
  await chooseAgentFilter("Channel", "Email", "email");
  await waitFor(() => expect(requestPaths("GET").at(-1)).toContain("channel=email"));
  fireEvent.click(await screen.findByRole("button", { name: "Replay matching" }));
  await screen.findByRole("alertdialog");
  const filters = { channel: "email", status: "dead_letter" };
  const preview = { filters, dryRun: true };
  await confirmAgentAction("Confirm replay", "2 matching", () => expect(bodies).toEqual([preview]));
  await waitFor(() => expect(bodies).toEqual([preview, { filters, dryRun: false }]));
});

it.each([0, 501])(
  "does not offer confirmation for a preview of %d matching dead letters",
  async (matched) => {
    server.use(
      api.post(batchPath, ({ response }) =>
        response(200).json({ matched, enqueued: 0, limit: 500 }),
      ),
    );
    await renderAgentRoute(Route, path, [read, operate], { locale: "en-US" });
    await screen.findAllByText("a***@example.test");
    fireEvent.click(screen.getByRole("button", { name: "Replay matching" }));
    await screen.findByText(
      matched
        ? "501 matches. Narrow your filters to 500 deliveries or fewer."
        : "No matching dead letters to replay.",
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(requestPaths("POST")).toEqual([batchPath]);
  },
);

it("discards a pending replay preview when its filters change", async () => {
  const pending = Promise.withResolvers<void>();
  server.use(
    api.post(batchPath, async ({ request, response }) => {
      const body = await request.json();
      if ("filters" in body && !body.filters.channel) await pending.promise;
      return response(200).json({ matched: 2, enqueued: 0, limit: 500 });
    }),
  );
  await renderAgentRoute(Route, path, [read, operate], { locale: "en-US" });
  await screen.findAllByText("a***@example.test");
  const trigger = () => screen.getByRole("button", { name: "Replay matching" });
  fireEvent.click(trigger());
  await waitFor(() => expect(requestPaths("POST")).toEqual([batchPath]));
  await chooseAgentFilter("Channel", "Email", "email");
  await waitFor(() => expect(requestPaths("GET").at(-1)).toContain("channel=email"));
  pending.resolve();
  await waitFor(() => expect(trigger().hasAttribute("disabled")).toBe(false));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(trigger());
  await screen.findByRole("alertdialog");
  expect(requestPaths("POST")).toEqual([batchPath, batchPath]);
});
