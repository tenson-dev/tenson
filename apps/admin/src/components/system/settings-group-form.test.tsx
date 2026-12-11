// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { defineSetting, defineSettingGroup, siteNameSetting } from "@workspace/shared/settings";
import { type ComponentProps, act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { loadAdminMessages } from "../../i18n/messages";
import { SettingsGroupForm } from "./settings-group-form";

const invalidRawValue = "4200 minutes";
const name = siteNameSetting.key;
const interval = defineSetting({
  key: "example.interval",
  name: "Interval",
  group: "general",
  type: "integer",
  schema: z.number().int().min(1),
  defaultValue: 1,
  labelKey: "settings.fields.siteName.label",
  descriptionKey: "settings.fields.siteName.description",
});
const secret = defineSetting({
  key: "example.credential",
  name: "Credential",
  group: "general",
  type: "string",
  schema: z.string().min(1),
  defaultValue: "secret-default",
  sensitive: true,
  labelKey: "settings.fields.siteName.label",
  descriptionKey: "settings.fields.siteName.description",
});
const group = defineSettingGroup({
  id: "general",
  labelKey: "settings.groups.general",
  settings: [siteNameSetting, interval, secret],
});

const editMetadata = { updatedByName: null, updatedAt: null };
const items: ComponentProps<typeof SettingsGroupForm>["items"] = [
  {
    ...editMetadata,
    key: name,
    source: "default",
    value: siteNameSetting.defaultValue,
    defaultValue: siteNameSetting.defaultValue,
    configured: false,
    sensitive: false,
  },
  {
    ...editMetadata,
    key: interval.key,
    source: "invalid",
    value: null,
    defaultValue: interval.defaultValue,
    configured: true,
    sensitive: false,
    invalidRawValue,
  },
  {
    ...editMetadata,
    key: secret.key,
    source: "config",
    value: null,
    defaultValue: null,
    configured: true,
    sensitive: true,
  },
];

function changeValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderGroup(canUpdate = true) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const invalidate = vi.spyOn(router, "invalidate");
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ id: group.id, items }));
  vi.stubGlobal("fetch", fetch);

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const messages = await loadAdminMessages("en-US");
  const queryClient = new QueryClient();

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterContextProvider router={router}>
          <IntlProvider locale="en-US" messages={messages}>
            <SettingsGroupForm canUpdate={canUpdate} group={group} items={items} />
          </IntlProvider>
        </RouterContextProvider>
      </QueryClientProvider>,
    );
  });

  return {
    container,
    fetch,
    invalidate,
    input: (key: string) =>
      container.querySelector<HTMLInputElement>(`#${CSS.escape("setting-" + key)}`)!,
    save: () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    close: async () => {
      await act(async () => root.unmount());
      container.remove();
      queryClient.clear();
    },
  };
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

describe("System Settings group form", () => {
  it("saves only changed fields while displaying an invalid sibling and keeping sensitive values blank", async () => {
    const view = await renderGroup();
    try {
      expect(view.container.textContent).toContain("Invalid");
      expect(view.container.textContent).toContain(invalidRawValue);
      expect(view.input(secret.key).value).toBe("");
      expect(view.input(secret.key).placeholder).toContain("Configured");
      expect(view.save().disabled).toBe(true);

      await act(async () => changeValue(view.input(name), "  North Star  "));
      await act(async () => view.save().click());

      expect(view.fetch).toHaveBeenCalledOnce();
      const request = new Request(view.fetch.mock.calls[0]?.[0] ?? "");
      expect(request.method).toBe("PATCH");
      expect(new URL(request.url).pathname).toBe("/api/settings/general");
      await expect(request.json()).resolves.toEqual({ [name]: "North Star" });
      expect(view.invalidate).toHaveBeenCalledOnce();
    } finally {
      await view.close();
    }
  });

  it("shows a field validation error before sending an invalid change", async () => {
    const view = await renderGroup();
    try {
      await act(async () => changeValue(view.input(name), " "));
      await act(async () => view.save().click());
      expect(view.input(name).getAttribute("aria-invalid")).toBe("true");
      expect(view.fetch).not.toHaveBeenCalled();
    } finally {
      await view.close();
    }
  });

  it("allows a reader to inspect settings without entering or submitting changes", async () => {
    const view = await renderGroup(false);
    try {
      expect(view.input(name).disabled).toBe(true);
      expect(view.input(secret.key).disabled).toBe(true);
      expect(view.save()).toBeNull();
      expect(view.fetch).not.toHaveBeenCalled();
    } finally {
      await view.close();
    }
  });
});
