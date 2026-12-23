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
} from "@tenson/shared/settings";
import { cleanup, render, fireEvent, screen } from "@testing-library/react";
import { type ComponentProps, act } from "react";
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

const editMetadata = { updatedByName: null, updatedByArchived: false, updatedAt: null };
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

  const messages = await loadAdminMessages("en-US");
  const queryClient = new QueryClient();

  const form = (currentItems: typeof items) => (
    <QueryClientProvider client={queryClient}>
      <RouterContextProvider router={router}>
        <IntlProvider locale="en-US" messages={messages}>
          <SettingsGroupForm
            scope="system"
            canUpdate={canUpdate}
            group={definition}
            items={currentItems}
          />
        </IntlProvider>
      </RouterContextProvider>
    </QueryClientProvider>
  );
  const { container, rerender } = render(form(initialItems));

  return {
    container,
    fetch,
    renderItems: (currentItems: typeof items) => rerender(form(currentItems)),
    invalidate,
    input: (key: string) =>
      container.querySelector<HTMLInputElement>(`#${CSS.escape("setting-" + key)}`)!,
    save: () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    resetItem: (key: string) =>
      container
        .querySelector(`#${CSS.escape("setting-" + key)}`)
        ?.closest('[data-slot="field"]')
        ?.querySelector<HTMLButtonElement>("button[aria-label]"),
    resetGroup: () => screen.queryByRole("button", { name: "Restore group defaults" }),
    close: () => {
      cleanup();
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

      fireEvent.input(view.input(name), { target: { value: "  North Star  " } });
      await act(async () => view.save().click());

      expect(view.fetch).toHaveBeenCalledOnce();
      const request = new Request(view.fetch.mock.calls[0]?.[0] ?? "");
      expect(request.method).toBe("PATCH");
      expect(new URL(request.url).pathname).toBe("/api/settings/general");
      await expect(request.json()).resolves.toEqual({ [name]: "North Star" });
      expect(view.invalidate).toHaveBeenCalledOnce();
    } finally {
      view.close();
    }
  });

  it("shows a field validation error before sending an invalid change", async () => {
    const view = await renderGroup();
    try {
      fireEvent.input(view.input(name), { target: { value: " " } });
      await act(async () => view.save().click());
      expect(view.input(name).getAttribute("aria-invalid")).toBe("true");
      expect(view.fetch).not.toHaveBeenCalled();
    } finally {
      view.close();
    }
  });

  it("restores a single override and keeps draft changes in sibling settings", async () => {
    const currentItems = items.map((item) =>
      item.key === name ? { ...item, source: "config" as const, value: "Current brand" } : item,
    );
    const view = await renderGroup(true, currentItems);
    try {
      fireEvent.input(view.input(name), { target: { value: "New brand draft" } });
      fireEvent.input(view.input(secret.key), { target: { value: "New private draft" } });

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

      view.renderItems(items);
      expect(view.input(name).value).toBe(siteNameSetting.defaultValue);
      expect(view.input(secret.key).value).toBe("New private draft");
      expect(view.resetItem(name)).toBeNull();
      expect(view.save().disabled).toBe(false);
    } finally {
      view.close();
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
      fireEvent.input(view.input(name), { target: { value: "Pending site change" } });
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
      view.close();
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

      fireEvent.input(view.input(exportDays.key), { target: { value: "366" } });
      await act(async () => view.save().click());
      expect(view.input(exportDays.key).getAttribute("aria-invalid")).toBe("true");
      expect(view.fetch).not.toHaveBeenCalled();

      fireEvent.input(view.input(exportDays.key), { target: { value: "14" } });
      fireEvent.input(view.input(audit.key), { target: { value: "0" } });
      await act(async () => view.save().click());
      expect(view.fetch).toHaveBeenCalledOnce();
      const request = new Request(view.fetch.mock.calls[0]?.[0] ?? "");
      expect(request.method).toBe("PATCH");
      expect(new URL(request.url).pathname).toBe("/api/settings/retention");
      await expect(request.json()).resolves.toEqual({ [exportDays.key]: 14, [audit.key]: 0 });
    } finally {
      view.close();
    }
  });

  it("allows a reader to inspect settings without entering or submitting changes", async () => {
    const view = await renderGroup(false);
    try {
      expect(view.input(name).disabled).toBe(true);
      expect(view.input(secret.key).disabled).toBe(true);
      expect(view.save()).toBeNull();
      expect(view.resetItem(secret.key)).toBeNull();
      expect(view.resetGroup()).toBeNull();
      expect(view.fetch).not.toHaveBeenCalled();
    } finally {
      view.close();
    }
  });

  it.each([
    { locale: "zh-CN" as const, updatedBy: "更新人：离职配置员", archived: "已归档" },
    { locale: "en-US" as const, updatedBy: "Updated by 离职配置员", archived: "Archived" },
    { locale: "ja-JP" as const, updatedBy: "更新者：离职配置员", archived: "アーカイブ済み" },
  ])(
    "renders historical updater name and archived indicator in $locale",
    async ({ locale, updatedBy, archived }) => {
      const messages = await loadAdminMessages(locale);
      const history = createMemoryHistory({ initialEntries: ["/system/settings"] });
      const router = createRouter({
        routeTree: createRootRoute({ component: () => null }),
        history,
      });
      await router.load();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      const settingItems: ComponentProps<typeof SettingsGroupForm>["items"] = [
        {
          key: name,
          source: "config",
          value: "Custom Site",
          defaultValue: siteNameSetting.defaultValue,
          configured: true,
          sensitive: false,
          updatedByName: "离职配置员",
          updatedByArchived: true,
          updatedAt: "2026-12-14T00:00:00.000Z",
        },
        {
          key: interval.key,
          source: "config",
          value: 5,
          defaultValue: interval.defaultValue,
          configured: true,
          sensitive: false,
          updatedByName: "在职配置员",
          updatedByArchived: false,
          updatedAt: "2026-12-14T00:00:00.000Z",
        },
        {
          key: secret.key,
          source: "default",
          value: null,
          defaultValue: null,
          configured: false,
          sensitive: true,
          updatedByName: null,
          updatedByArchived: false,
          updatedAt: null,
        },
      ];

      const view = render(
        <QueryClientProvider client={queryClient}>
          <IntlProvider locale={locale} messages={messages} timeZone="UTC">
            <RouterContextProvider router={router}>
              <SettingsGroupForm
                scope="system"
                canUpdate={false}
                group={group}
                items={settingItems}
              />
            </RouterContextProvider>
          </IntlProvider>
        </QueryClientProvider>,
      );

      try {
        expect(view.container.textContent).toContain(updatedBy);
        expect(view.container.textContent).toContain(archived);
        expect(view.container.textContent).toContain("在职配置员");
        expect(screen.getAllByText(archived)).toHaveLength(1);
      } finally {
        view.unmount();
        queryClient.clear();
      }
    },
  );

  it("renders declarative sections, textarea widgets, and disables subordinate fields via dependsOn", async () => {
    const parentToggle = defineSetting({
      key: "example.parentToggle",
      name: "Parent toggle",
      group: "general",
      type: "boolean",
      schema: z.boolean(),
      defaultValue: false,
      labelKey: "settings.fields.siteName.label",
      descriptionKey: "settings.fields.siteName.description",
    });
    const childNote = defineSetting({
      key: "example.childNote",
      name: "Child note",
      group: "general",
      type: "string",
      schema: z.string().max(200),
      defaultValue: "",
      widget: "textarea",
      dependsOn: { key: parentToggle.key, equals: true },
      labelKey: "settings.fields.siteName.label",
      descriptionKey: "settings.fields.siteName.description",
    });
    const declarativeGroup = defineSettingGroup({
      id: "general",
      labelKey: "settings.groups.general",
      sections: [
        {
          id: "section-a",
          titleKey: "system.settings.sections.agentChat",
          keys: [parentToggle.key, childNote.key],
        },
      ],
      settings: [parentToggle, childNote],
    });
    const declarativeItems: ComponentProps<typeof SettingsGroupForm>["items"] = [
      {
        ...editMetadata,
        key: parentToggle.key,
        source: "default",
        value: false,
        defaultValue: false,
        configured: false,
        sensitive: false,
      },
      {
        ...editMetadata,
        key: childNote.key,
        source: "default",
        value: "",
        defaultValue: "",
        configured: false,
        sensitive: false,
      },
    ];

    const view = await renderGroup(true, declarativeItems, declarativeGroup);
    try {
      const textarea = view.container.querySelector<HTMLTextAreaElement>(
        `#${CSS.escape("setting-" + childNote.key)}`,
      );
      expect(textarea?.tagName).toBe("TEXTAREA");
      const childRow = textarea?.closest(".transition-opacity");
      expect(childRow?.className).toContain("opacity-60");

      const toggle = view.container.querySelector<HTMLButtonElement>(
        `#${CSS.escape("setting-" + parentToggle.key)}`,
      );
      await act(async () => toggle?.click());
      expect(childRow?.className).not.toContain("opacity-60");
    } finally {
      view.close();
    }
  });
});
