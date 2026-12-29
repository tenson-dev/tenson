// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS, type PermissionCode } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { publicSettingsDefaults, webhookSettings } from "@tenson/shared/settings";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { loadAdminMessages } from "@/i18n/messages";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";
import { Route as SettingsRoute } from "@/routes/_dashboard/system/settings";
import { Route } from "@/routes/_dashboard/system/webhooks";

import { agent, confirmAgentAction } from "../../support/agent-confirmation";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
const timestamp = "2026-12-01T00:00:00.000Z";
const subscription: ApiComponents["schemas"]["WebhookSubscriptionHealth"] = {
  id: 7,
  name: "Operations",
  url: "https://example.org/hook",
  events: ["custom.done", "user.created", "retired.event"],
  enabled: true,
  secretPrefix: "whsec_abc",
  timeoutMs: 10000,
  maxAttempts: 5,
  createdAt: timestamp,
  updatedAt: timestamp,
  consecutiveFailures: 1,
  healthStatus: "degraded",
  deadLetterCount24h: 17,
};
const delivery: ApiComponents["schemas"]["WebhookDeliveryItem"] = {
  id: "d1",
  subscriptionId: 7,
  subscriptionName: subscription.name,
  eventType: "custom.done",
  eventId: "evt-1",
  targetUrl: subscription.url,
  status: "failed",
  attemptCount: 1,
  maxAttempts: 5,
  lastStatusCode: 500,
  lastError: null,
  durationMs: 100,
  nextRetryAt: null,
  deliveredAt: null,
  replayedFromId: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};
function event(type: string, label: string, description: string) {
  return {
    type,
    label,
    description,
    labelKey: type + ".label",
    descriptionKey: type + ".description",
  };
}
const catalog = {
  groups: [
    {
      group: "Custom",
      label: "Custom",
      events: [event("custom.done", "Task done", "A task was completed.")],
    },
    {
      group: "Users",
      label: "Users",
      events: [event("user.created", "User added", "A user was created.")],
    },
  ],
};
const subscriptions = [
  subscription,
  {
    ...subscription,
    id: 8,
    name: "Healthy endpoint",
    events: ["custom.done"],
    healthStatus: "healthy" as const,
  },
  {
    ...subscription,
    id: 9,
    name: "Broken endpoint",
    events: ["user.created"],
    healthStatus: "unhealthy" as const,
  },
];
const deliveries = [
  delivery,
  { ...delivery, id: "d2", status: "dead_letter" as const },
  { ...delivery, id: "d3", status: "succeeded" as const },
];

let unbind: () => void;
beforeEach(() => {
  unbind = bindTestRegionalPreferences();
  server.use(
    api.get("/api/webhooks/events", ({ response }) => response(200).json(catalog)),
    api.get("/api/webhooks", ({ response }) =>
      response(200).json({
        items: subscriptions,
        total: subscriptions.length,
        page: 1,
        pageSize: 20,
      }),
    ),
    api.get("/api/webhooks/deliveries", ({ response }) =>
      response(200).json({
        items: deliveries,
        total: deliveries.length,
        page: 1,
        pageSize: 20,
      }),
    ),
    api.patch("/api/webhooks/{id}", ({ response }) => response(200).json(subscription)),
  );
});
afterEach(() => {
  cleanup();
  unbind();
  vi.useRealTimers();
});

const root = createRootRoute();
const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
const webhooks = Route.update({
  path: "/system/webhooks",
  getParentRoute: () => dashboard,
} as Parameters<typeof Route.update>[0]);
const settings = SettingsRoute.update({
  path: "/system/settings",
  getParentRoute: () => dashboard,
} as Parameters<typeof SettingsRoute.update>[0]);
const routeTree = root.addChildren([dashboard.addChildren([webhooks, settings])]);

async function show(path: string, permissions: PermissionCode[] = [], locale: Locale = "en-US") {
  const messages = await loadAdminMessages(locale);
  const authz: AuthzMe = {
    userId: "operator",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    roleCodes: [],
    dataScopes: [],
    isSuperAdmin: false,
    permissions: [PERMISSIONS.SYSTEM_WEBHOOK_LIST, ...permissions],
  };
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    context: {
      authz,
      regional: { locale, timezone: "UTC", messages },
      publicSettings: publicSettingsDefaults,
    },
    routeTree,
  });
  await router.load();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale={locale} messages={messages} timeZone="UTC">
        <UiLocaleProvider locale={locale}>
          <AuthzProvider initialAuthz={authz}>
            <RouterProvider router={router} />
          </AuthzProvider>
        </UiLocaleProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
  return messages;
}

const deliveriesUrl = "/system/webhooks?tab=deliveries";
const replayPermission = [PERMISSIONS.SYSTEM_WEBHOOK_REPLAY];
const batchPath = "/api/webhooks/deliveries/batch-replay";
const button = (name: string) => screen.getByRole("button", { name });
const lastQuery = () =>
  new URL(calls.findLast((r) => new URL(r.url).pathname === "/api/webhooks/deliveries")!.url)
    .searchParams;

async function edit() {
  await show("/system/webhooks", [PERMISSIONS.SYSTEM_WEBHOOK_UPDATE]);
  const row = (await screen.findByText("Unregistered events")).closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: "Edit Operations (#7)" }));
  return within(await screen.findByRole("dialog"));
}

it("shows sliding health and 24h counts, warning even when an unregistered event is beyond the first two", async () => {
  await show("/system/webhooks");
  const row = within((await screen.findByText("Unregistered events")).closest("tr")!);
  expect(row.getByText("Operations")).toBeTruthy();
  expect(row.getByText("Degraded")).toBeTruthy();
  expect(row.getByText("17")).toBeTruthy();
  expect(screen.getByText("Healthy")).toBeTruthy();
  expect(screen.getByText("Unhealthy")).toBeTruthy();
  expect(screen.getByText("Dead letters (24h)")).toBeTruthy();
  fireEvent.click(button("Refresh"));
  await waitFor(() =>
    expect(calls.filter((r) => r.url.endsWith("/api/webhooks/events"))).toHaveLength(2),
  );
});

it("requires confirmation before rotating a signing secret and hides the replacement", async () => {
  server.use(
    api.post("/api/webhooks/{id}/rotate-secret", ({ response }) =>
      response(200).json({
        id: subscription.id,
        secretPrefix: "whsec_new",
        signingSecret: "rotated-signing-secret",
      }),
    ),
  );
  const { operations } = await show("/system/webhooks", [
    PERMISSIONS.SYSTEM_WEBHOOK_UPDATE,
    PERMISSIONS.SYSTEM_WEBHOOK_TEST,
  ]);
  const row = (await screen.findByText("Unregistered events")).closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: "Actions for Operations (#7)" }));
  fireEvent.click(await screen.findByText(operations.webhooksRotateSecret));
  await screen.findByRole("alertdialog");
  await confirmAgentAction(
    {
      ref: operations.webhooksRotateSecret,
      action: "press",
      args: [operations.webhooksRotateSecret],
    },
    "The previous secret will stop working immediately.",
    () => {
      expect(calls.some((r) => r.method === "POST")).toBe(false);
    },
  );
  await screen.findByText("rotated-signing-secret");
  expect(calls.filter((r) => r.method === "POST").map((r) => new URL(r.url).pathname)).toEqual([
    "/api/webhooks/7/rotate-secret",
  ]);
  expect(JSON.stringify(agent.snapshot())).not.toContain("rotated-signing-secret");
});

it("creates a subscription with event IDs from the active catalog", async () => {
  server.use(
    api.post("/api/webhooks", ({ response }) =>
      response(201).json({ ...subscription, signingSecret: "test-signing-secret" }),
    ),
  );
  const { operations } = await show("/system/webhooks", [PERMISSIONS.SYSTEM_WEBHOOK_CREATE]);
  await screen.findByText("Unregistered events");
  fireEvent.click(button("New subscription"));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.input(dialog.getByPlaceholderText("e.g. Security SIEM forwarder"), {
    target: { value: "Alerts" },
  });
  fireEvent.input(dialog.getByPlaceholderText("https://hooks.example.com/events"), {
    target: { value: subscription.url },
  });
  fireEvent.click(dialog.getByRole("checkbox", { name: /User added/ }));
  fireEvent.click(dialog.getByRole("button", { name: "New subscription" }));
  await screen.findByText("test-signing-secret");
  const snapshot = JSON.stringify(agent.snapshot());
  expect(snapshot).not.toContain("test-signing-secret");
  expect(snapshot).not.toContain(operations.webhooksCopySecret);
  expect(snapshot).not.toContain(operations.webhooksSecretDialogTitle);
  expect(
    await calls
      .find((r) => r.method === "POST")!
      .clone()
      .json(),
  ).toMatchObject({
    name: "Alerts",
    events: ["custom.done", "user.created"],
  });
});

it("groups localized choices, keeps retired events readable and only sends registered replacements", async () => {
  const dialog = await edit();
  for (const text of [
    "Custom",
    "Users",
    "Task done",
    "A task was completed.",
    "User added",
    "Unregistered events",
  ]) {
    expect(dialog.getByText(text)).toBeTruthy();
  }
  expect(dialog.queryByText("webhook.test")).toBeNull();
  const retired = dialog.getByRole("checkbox", { name: "retired.event" });
  expect(retired.id).toBeTruthy();
  fireEvent.click(dialog.getByRole("checkbox", { name: /User added/ }));
  const save = dialog.getByRole("button", { name: "Save changes" });
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.click(retired);
  fireEvent.click(save);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    await calls
      .find((r) => r.method === "PATCH")!
      .clone()
      .json(),
  ).toMatchObject({ events: ["custom.done"] });
});

it("keeps the original event list untouched when only the name changes", async () => {
  const dialog = await edit();
  fireEvent.input(dialog.getByDisplayValue("Operations"), { target: { value: "Updated" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const body = await calls
    .find((r) => r.method === "PATCH")!
    .clone()
    .json();
  expect(body.name).toBe("Updated");
  expect(body).not.toHaveProperty("events");
});

it("does not flag all subscriptions as retired when the event registry fails to load", async () => {
  server.use(api.get("/api/webhooks/events", () => new Response(null, { status: 500 })));
  await show("/system/webhooks");
  await screen.findByText("Operations");
  await screen.findByText("Could not load the event catalog.");
  expect(screen.queryByText("Unregistered events")).toBeNull();
});

it("filters by registered domain events and webhook.test without offering read-only viewers replay actions", async () => {
  await show(deliveriesUrl);
  await screen.findByText("Succeeded");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /replay/i })).toBeNull();
  const openEvents = () =>
    fireEvent.click(
      screen
        .getAllByRole("button", { name: /Event type/ })
        .find((node) => node.getAttribute("aria-haspopup") === "menu")!,
    );
  openEvents();
  expect(await screen.findByText("Custom")).toBeTruthy();
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Task done" }));
  await waitFor(() => expect(lastQuery().get("eventType")).toBe("custom.done"));
  openEvents();
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Test delivery" }));
  await waitFor(() => expect(lastQuery().get("eventType")).toBe("webhook.test"));
});

it("confirms only selected failed or dead-letter IDs, clears selection and dismisses the summary", async () => {
  server.use(
    api.post(batchPath, ({ response }) =>
      response(200).json({
        matched: 2,
        enqueued: 1,
        skippedDisabled: 1,
        skippedAlreadyReplayed: 0,
      }),
    ),
  );
  await show(deliveriesUrl, replayPermission);
  await screen.findByText("Succeeded");
  const checkbox = (id: string) => screen.getByRole("checkbox", { name: "Select delivery " + id });
  expect(checkbox("d3").hasAttribute("disabled")).toBe(true);
  for (const id of ["d1", "d2"]) {
    expect(checkbox(id).id).toBeTruthy();
    fireEvent.click(checkbox(id));
  }
  fireEvent.click(await screen.findByRole("button", { name: "Replay selected" }));
  expect(calls.some((r) => r.method === "POST")).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm replay" }));
  const result = await screen.findByText(/Matched 2, queued 1. Skipped 1/);
  expect(
    await calls
      .find((r) => r.method === "POST")!
      .clone()
      .json(),
  ).toEqual({
    deliveryIds: ["d1", "d2"],
    dryRun: false,
    excludeAlreadyReplayed: true,
  });
  expect(screen.queryByText("Replay selected")).toBeNull();
  expect(result.closest("output")?.querySelector("svg[aria-hidden]")).toBeTruthy();
  fireEvent.click(button("Dismiss replay result"));
  expect(screen.queryByText(/Matched 2/)).toBeNull();
});

it("previews the inclusive day range across all pages, rechecks the toggle and executes exactly the previewed filters", async () => {
  vi.setSystemTime(new Date("2026-12-12T01:30:00Z"));
  const recheck = Promise.withResolvers<void>();
  const bodies: ApiComponents["schemas"]["WebhookBatchReplayRequest"][] = [];
  server.use(
    api.post(batchPath, async ({ request, response }) => {
      const body = await request.json();
      bodies.push(body);
      if (body.dryRun && !body.excludeAlreadyReplayed) await recheck.promise;
      return response(200).json({
        matched: 8,
        skippedDisabled: 2,
        skippedAlreadyReplayed: body.excludeAlreadyReplayed ? 3 : 0,
        enqueued: body.dryRun ? 0 : 6,
      });
    }),
  );
  await show(
    deliveriesUrl + "&subscriptionId=7&eventType=custom.done&status=failed",
    replayPermission,
  );
  await screen.findByText("Succeeded");
  fireEvent.click(document.querySelector('[data-slot="date-picker-trigger"]')!);
  fireEvent.click(await screen.findByRole("button", { name: "Today" }));
  const filters = {
    status: "failed",
    subscriptionId: 7,
    eventType: "custom.done",
    createdFrom: "2026-12-12T00:00:00.000Z",
    createdTo: "2026-12-12T23:59:59.999Z",
  };
  await waitFor(() => {
    for (const [key, value] of Object.entries(filters))
      expect(lastQuery().get(key)).toBe(String(value));
    expect(button("Batch replay matching").hasAttribute("disabled")).toBe(false);
  });
  fireEvent.click(button("Batch replay matching"));
  await screen.findByText(
    "Matched 8. Will skip 2 for disabled subscriptions and 3 already replayed.",
  );
  expect(bodies).toEqual([{ filters, dryRun: true, excludeAlreadyReplayed: true }]);
  const toggle = screen.getByRole("switch", { name: "Exclude already replayed deliveries" });
  expect(toggle.id).toBeTruthy();
  fireEvent.click(toggle);
  expect(button("Confirm replay").hasAttribute("disabled")).toBe(true);
  recheck.resolve();
  await screen.findByText(
    "Matched 8. Will skip 2 for disabled subscriptions and 0 already replayed.",
  );
  expect(bodies[1]).toEqual({ filters, dryRun: true, excludeAlreadyReplayed: false });
  fireEvent.click(button("Confirm replay"));
  await screen.findByText(
    "Matched 8, queued 6. Skipped 2 for disabled subscriptions and 0 already replayed.",
  );
  expect(bodies[2]).toEqual({ filters, dryRun: false, excludeAlreadyReplayed: false });
  expect(bodies).toHaveLength(3);
});

it("uses dead letters by default and blocks over 500 matches before subtracting skipped deliveries", async () => {
  server.use(
    api.post(batchPath, ({ response }) =>
      response(200).json({
        matched: 501,
        enqueued: 0,
        skippedDisabled: 10,
        skippedAlreadyReplayed: 30,
      }),
    ),
  );
  await show(deliveriesUrl, replayPermission);
  await screen.findByText("Succeeded");
  fireEvent.click(button("Batch replay matching"));
  await screen.findByText(/The batch limit is 500/);
  expect(screen.getByText(/Matched 501/)).toBeTruthy();
  expect(button("Confirm replay").hasAttribute("disabled")).toBe(true);
  expect(
    await calls
      .find((r) => r.method === "POST")!
      .clone()
      .json(),
  ).toEqual({
    filters: { status: "dead_letter" },
    dryRun: true,
    excludeAlreadyReplayed: true,
  });
});

it("prevents confirmation after a failed preview and when every matching delivery is skipped", async () => {
  let failed = true;
  server.use(
    api.post(batchPath, ({ response }) => {
      if (failed) return new Response(null, { status: 500 });
      return response(200).json({
        matched: 3,
        enqueued: 0,
        skippedDisabled: 1,
        skippedAlreadyReplayed: 2,
      });
    }),
  );
  await show(deliveriesUrl, replayPermission);
  await screen.findByText("Succeeded");
  fireEvent.click(button("Batch replay matching"));
  await screen.findByText("Could not preview the replay.");
  expect(button("Confirm replay").hasAttribute("disabled")).toBe(true);
  failed = false;
  fireEvent.click(button("Retry"));
  await screen.findByText(/Matched 3/);
  expect(button("Confirm replay").hasAttribute("disabled")).toBe(true);
});

it("does not offer batch replay for a non-replayable status filter", async () => {
  await show(deliveriesUrl + "&status=succeeded", replayPermission);
  await screen.findAllByText("Operations");
  expect(screen.queryByText("Batch replay matching")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it.each(["zh-CN", "en-US", "ja-JP"] as const)(
  "renders all four webhook alert settings with labels and descriptions in %s",
  async (locale) => {
    const items = webhookSettings.settings.map(({ key, defaultValue }) => ({
      key,
      value: defaultValue,
      defaultValue,
      source: "default" as const,
      configured: false,
      sensitive: false,
      updatedAt: null,
      updatedByName: null,
      updatedByArchived: false,
    }));
    server.use(
      api.get("/api/settings", ({ response }) =>
        response(200).json({ groups: [{ id: "webhook", items }] }),
      ),
    );
    const { settings } = await show(
      "/system/settings?group=webhook",
      [PERMISSIONS.SYSTEM_SETTING_READ, PERMISSIONS.SYSTEM_SETTING_UPDATE],
      locale,
    );
    const tab = await screen.findByRole("tab", { name: settings.groups.webhook });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    const panel = within(await screen.findByRole("tabpanel"));
    for (const field of [
      "alertWindowMinutes",
      "alertFailureRateThreshold",
      "alertMinDeliveries",
      "alertCooldownMinutes",
    ] as const) {
      const { label, description } = settings.fields[field];
      expect(await panel.findByText(description)).toBeTruthy();
      const id = "setting-sys.webhook." + field;
      expect(panel.getByText(label).getAttribute("for")).toBe(id);
      expect(document.getElementById(id)).toBeInstanceOf(HTMLInputElement);
    }
  },
);
