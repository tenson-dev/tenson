import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import { ConfigKeyCell, ConfigValueCell } from "@/components/system/config-table-cells";
import { loadAdminMessages } from "@/i18n/messages";

describe("System Config table cells", () => {
  it("shows the managed badge and links to its group for Users with settings access", async () => {
    const rootRoute = createRootRoute();
    const settings = createRoute({ getParentRoute: () => rootRoute, path: "/system/settings" });
    const agent = createRoute({ getParentRoute: () => rootRoute, path: "/agent/settings" });
    const router = createRouter({
      history: createMemoryHistory(),
      routeTree: rootRoute.addChildren([settings, agent]),
    });
    await router.load();
    const messages = await loadAdminMessages("en-US");
    const config = { configKey: "sys.name", managedGroup: "general" };
    const renderKey = (canReadSettings: boolean, item = config, canReadAgentSettings = false) =>
      renderToStaticMarkup(
        <RouterContextProvider router={router}>
          <IntlProvider locale="en-US" messages={messages}>
            <ConfigKeyCell
              canReadSettings={canReadSettings}
              canReadAgentSettings={canReadAgentSettings}
              config={item}
            />
          </IntlProvider>
        </RouterContextProvider>,
      );

    const authorized = renderKey(true);
    expect(authorized).toContain("Managed by System Settings");
    expect(authorized).toContain('href="/system/settings?group=general"');
    expect(renderKey(false)).toContain("Managed by System Settings");
    expect(renderKey(false)).not.toContain("<a");
    const policy = { configKey: "agent.allowSessionModelOverride", managedGroup: "agent" };
    expect(renderKey(true, policy)).toContain("Managed by Agent Settings");
    expect(renderKey(true, policy)).not.toContain("<a");
    expect(renderKey(false, policy, true)).toContain('href="/agent/settings?group=agent"');
  });

  it("labels a redacted value without including any value in the text or title", async () => {
    const messages = await loadAdminMessages("en-US");
    const rawValue = "internal connection value";
    const html = renderToStaticMarkup(
      <IntlProvider locale="en-US" messages={messages}>
        <ConfigValueCell config={{ configValue: rawValue, isSensitive: true }} />
      </IntlProvider>,
    );
    expect(html).toContain("Sensitive value hidden");
    expect(html).not.toContain(rawValue);
  });
});
