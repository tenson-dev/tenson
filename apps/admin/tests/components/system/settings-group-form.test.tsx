// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import {
  defineSetting,
  defineSettingGroup,
  exportRetentionDaysSetting,
  logRetentionDaysSettings,
  retentionSettings,
  siteNameSetting,
} from "@workspace/shared/settings";
import { type ComponentProps, act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { SettingsGroupForm } from "@/components/system/settings-group-form";
import { loadAdminMessages } from "@/i18n/messages";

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

async function renderGroup(
  canUpdate = true,
  initialItems = items,
  definition: ComponentProps<typeof SettingsGroupForm>["group"] = group,
) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const invalidate = vi.spyOn(router, "invalidate");
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ id: definition.id, items: initialItems }),
  );
  vi.stubGlobal("fetch", fetch);

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const messages = await loadAdminMessages("en-US");
  const queryClient = new QueryClient();

  const renderItems = (currentItems: typeof items) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <RouterContextProvider router={router}>
            <IntlProvider locale="en-US" messages={messages}>
              <SettingsGroupForm canUpdate={canUpdate} group={definition} items={currentItems} />
            </IntlProvider>
          </RouterContextProvider>
        </QueryClientProvider>,
      );
    });

  await renderItems(initialItems);

  return {
    container,
    fetch,
    renderItems,
    invalidate,
    input: (key: string) =>
      container.querySelector<HTMLInputElement>(`#${CSS.escape("setting-" + key)}`)!,
    save: () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    resetItem: (key: string) =>
      container
        .querySelector(`#${CSS.escape("setting-" + key)}`)
        ?.closest('[data-slot="field"]')
        ?.querySelector<HTMLButtonElement>("button[aria-label]"),
    resetGroup: () =>
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Restore group defaults",
      ),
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

  it("restores a single override and keeps draft changes in sibling settings", async () => {
    const currentItems = items.map((item) =>
      item.key === name ? { ...item, source: "config" as const, value: "Current brand" } : item,
    );
    const view = await renderGroup(true, currentItems);
    try {
      await act(async () => changeValue(view.input(name), "New brand draft"));
      await act(async () => changeValue(view.input(secret.key), "New private draft"));

      const reset = view.resetItem(name);
      expect(reset?.textContent).toBe("Restore default");
      await act(async () => {
        reset!.click();
        await vi.waitFor(() => expect(view.invalidate).toHaveBeenCalledOnce());
      });

      const request = new Request(view.fetch.mock.calls[0]?.[0] ?? "");
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe("/api/settings/general/reset");
      await expect(request.json()).resolves.toEqual({ keys: [name] });
      expect(view.invalidate).toHaveBeenCalledOnce();

      await view.renderItems(items);
      expect(view.input(name).value).toBe(siteNameSetting.defaultValue);
      expect(view.input(secret.key).value).toBe("New private draft");
      expect(view.resetItem(name)).toBeNull();
      expect(view.save().disabled).toBe(false);
    } finally {
      await view.close();
    }
  });

  it("asks for confirmation before restoring a group and clears its drafts on success", async () => {
    const view = await renderGroup();
    const alert = () => document.querySelector('[role="alertdialog"][data-open]');
    const dialogButton = (label: string) =>
      [...(alert()?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent === label,
      );
    try {
      await act(async () => changeValue(view.input(name), "Pending site change"));
      await act(async () => view.resetGroup()!.click());
      expect(alert()?.textContent).toContain("Restore this group's defaults?");
      expect(view.fetch).not.toHaveBeenCalled();
      const cancel = dialogButton("Cancel");
      expect(cancel).toBeDefined();
      await act(async () => cancel!.click());
      expect(view.fetch).not.toHaveBeenCalled();

      await act(async () => view.resetGroup()!.click());
      const confirm = dialogButton("Restore defaults");
      expect(confirm).toBeDefined();
      await act(async () => {
        confirm!.click();
        await vi.waitFor(() => expect(view.invalidate).toHaveBeenCalledOnce());
      });

      const request = new Request(view.fetch.mock.calls[0]?.[0] ?? "");
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe("/api/settings/general/reset");
      expect(request.body).toBeNull();
      expect(view.invalidate).toHaveBeenCalledOnce();
      expect(view.input(name).value).toBe(siteNameSetting.defaultValue);
      expect(view.save().disabled).toBe(true);
    } finally {
      await view.close();
    }
  });

  it("validates retention limits and saves a zero value while leaving an invalid sibling untouched", async () => {
    const { audit, login } = logRetentionDaysSettings;
    const exportDays = exportRetentionDaysSetting;
    const configuredItems: typeof items = retentionSettings.settings.map(
      ({ key, defaultValue }) => ({
        ...editMetadata,
        key,
        source: key === login.key ? "invalid" : "default",
        value: key === login.key ? null : defaultValue,
        defaultValue,
        configured: key === login.key,
        sensitive: false,
        ...(key === login.key ? { invalidRawValue: "never" } : {}),
      }),
    );
    const view = await renderGroup(true, configuredItems, retentionSettings);
    try {
      expect(view.container.textContent).toContain("Export file retention days");
      expect(view.container.textContent).toContain("Use 0 to keep Audit Logs indefinitely.");
      expect(view.container.textContent).toContain("never");
      expect(view.input(audit.key).value).toBe("180");

      await act(async () => changeValue(view.input(exportDays.key), "366"));
      await act(async () => view.save().click());
      expect(view.input(exportDays.key).getAttribute("aria-invalid")).toBe("true");
      expect(view.fetch).not.toHaveBeenCalled();

      await act(async () => changeValue(view.input(exportDays.key), "14"));
      await act(async () => changeValue(view.input(audit.key), "0"));
      await act(async () => view.save().click());
      expect(view.fetch).toHaveBeenCalledOnce();
      const request = new Request(view.fetch.mock.calls[0]?.[0] ?? "");
      expect(request.method).toBe("PATCH");
      expect(new URL(request.url).pathname).toBe("/api/settings/retention");
      await expect(request.json()).resolves.toEqual({ [exportDays.key]: 14, [audit.key]: 0 });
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
      expect(view.resetItem(secret.key)).toBeNull();
      expect(view.resetGroup()).toBeUndefined();
      expect(view.fetch).not.toHaveBeenCalled();
    } finally {
      await view.close();
    }
  });
});
