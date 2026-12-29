// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { CacheKeyTable, useCacheKeys } from "@/components/monitor/cache/key-table";
import type { CacheConfirmAction, CacheKeyItem } from "@/components/monitor/cache/types";
import en from "@/i18n/messages/en-US";
import { useConfirmAction } from "@/lib/hooks/confirm-action";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));
afterEach(cleanup);

async function showKeys() {
  const keyItem = (key: string): CacheKeyItem => ({
    key,
    displayKey: "[REDACTED]",
    namespace: "agent",
    type: "string",
    ttlSeconds: 300,
  });
  let items = ["ref:first", "ref:second"].map(keyItem);
  server.use(
    api.get("/api/monitor/cache/keys", ({ request, response }) =>
      response(200).json({
        items: new URL(request.url).searchParams.has("keyword") ? [] : items,
        namespace: "agent",
        prefix: "agent:",
        hasMore: false,
        nextCursor: "0",
      }),
    ),
  );
  const inspected: string[] = [];
  const copied: CacheKeyItem[] = [];
  function Table() {
    return (
      <CacheKeyTable
        keys={useCacheKeys("agent")}
        activeNamespaceSpec={{
          id: "agent",
          label: "Agent",
          description: "",
          prefix: "agent:",
          readOnly: true,
          sensitive: true,
        }}
        canDeleteCache={false}
        copiedKey={null}
        deleteConfirm={useConfirmAction<CacheConfirmAction>()}
        openInspector={(item) => inspected.push(item.key)}
        handleCopyKey={async (item) => {
          copied.push(item);
        }}
      />
    );
  }
  const client = new QueryClient();
  const unbind = bindTestRegionalPreferences();
  onTestFinished(() => {
    client.clear();
    unbind();
  });
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <UiLocaleProvider locale="en-US">
          <Table />
        </UiLocaleProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
  await screen.findAllByText("[REDACTED]");
  return {
    agent: createAgent(),
    inspected,
    copied,
    refresh: async (keys: string[]) => {
      items = keys.map(keyItem);
      await act(async () => {
        await client.refetchQueries();
      });
    },
  };
}

it("selects one of two redacted keys without disclosing an operation handle in the snapshot or copy", async () => {
  const { agent, inspected, copied } = await showKeys();
  const snapshot = agent.snapshot();
  expect(JSON.stringify(snapshot)).not.toContain("ref:");
  const labels = snapshot.filter((item) => !item.offPage).map((item) => item.label);
  for (const number of [1, 2]) {
    for (const action of ["Cache key", "Copy key", "View value"]) {
      const label = `${action} [REDACTED] (#${number})`;
      expect(
        labels.filter((name) => name === label),
        label,
      ).toHaveLength(1);
    }
  }
  await act(async () => {
    const result = await agent.act({
      steps: [
        { ref: "Cache key [REDACTED] (#2)", action: "press" },
        { ref: "Copy key [REDACTED] (#2)", action: "press" },
        { ref: "View value [REDACTED] (#1)", action: "press" },
      ],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(inspected).toEqual(["ref:second", "ref:first"]);
  expect(copied).toMatchObject([{ key: "ref:second", displayKey: "[REDACTED]" }]);
  expect(document.body.textContent).not.toContain("ref:");
  expect(JSON.stringify(agent.snapshot())).not.toContain("ref:");
});

it("opens the selected key from a fresh snapshot without disclosing its new handle", async () => {
  const { agent, inspected, refresh } = await showKeys();
  await refresh(["ref:third", "ref:fourth", "ref:fifth"]);
  await screen.findByRole("button", { name: "Cache key [REDACTED] (#3)" });
  const snapshot = agent.snapshot();
  expect(JSON.stringify(snapshot)).not.toContain("ref:");
  const actions = snapshot.filter(
    (entry) => !entry.offPage && entry.label?.startsWith("Cache key "),
  );
  expect(actions.map((entry) => entry.label)).toEqual([
    "Cache key [REDACTED] (#1)",
    "Cache key [REDACTED] (#2)",
    "Cache key [REDACTED] (#3)",
  ]);
  const result = await agent.act({ steps: [{ ref: actions[1]!.ref, action: "press" }] });
  expect(result.ok, result.error?.message).toBe(true);
  expect(inspected).toEqual(["ref:fourth"]);
});

it("clears the key filter from an empty scan without confusing the search and results controls", async () => {
  const { agent } = await showKeys();
  await act(async () => {
    const result = await agent.act({
      steps: [{ ref: "Filter keys in this namespace", action: "setValue", args: ["missing"] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("missing");
  fireEvent.click(screen.getByRole("button", { name: "Scan" }));
  await screen.findByText("No matching cache keys in this namespace.");
  const labels = agent
    .snapshot()
    .filter((item) => !item.offPage && item.label?.startsWith("Clear"))
    .map((item) => item.label);
  expect(labels).toHaveLength(3);
  expect(labels).toEqual(
    expect.arrayContaining([
      "Clear filter for cache keys",
      "Clear filter to show all keys",
      "Clear key search",
    ]),
  );
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: "Clear key search", action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  await screen.findAllByText("[REDACTED]");
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("");
});
