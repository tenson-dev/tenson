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
  isSensitiveConfigKey,
  logRetentionDaysSettings,
  limitsSettings,
  storageMaxBytesSetting,
  mfaRequiredRolesSetting,
  retentionSettings,
  siteNameSetting,
  systemSettings,
} from "@tenson/shared/settings";
import { cleanup, render, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, act } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { SettingsGroupForm } from "@/components/system/settings-group-form";
import { loadAdminMessages } from "@/i18n/messages";

import { confirmAgentAction } from "../../support/agent-confirmation";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));

const invalidRawValue = "4200 minutes";
const name = siteNameSetting.key;
const interval = defineSetting({
  key: "example.interval",
  name: "Interval",
  group: "general",
  type: "integer",
  schema: z.number().int().min(1),
  defaultValue: 1,
  labelKey: "settings.fields.logoUrl.label",
  descriptionKey: "settings.fields.logoUrl.description",
});
const secret = defineSetting({
  key: "example.credential",
  name: "Credential",
  group: "general",
  type: "string",
  schema: z.string().min(1),
  defaultValue: "secret-default",
  sensitive: true,
  labelKey: "settings.fields.loginSubtitle.label",
  descriptionKey: "settings.fields.loginSubtitle.description",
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
  const respond = () => Response.json({ id: definition.id, items: initialItems });
  server.use(
    api.patch("/api/settings/{group}", respond),
    api.post("/api/settings/{group}/reset", respond),
  );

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
    renderItems: (currentItems: typeof items) => rerender(form(currentItems)),
    invalidate,
    input: (label: string) =>
      screen.getByLabelText<HTMLInputElement>(label, { exact: false, selector: "input" }),
    save: () => screen.getByRole<HTMLButtonElement>("button", { name: "Save" }),
    resetItem: (label: string) =>
      screen.queryByRole("button", { name: "Restore the default for " + label }),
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
  it("renders password policy defaults as switches and integer steppers", async () => {
    const security = systemSettings.getGroup("security")!;
    const policyKeys = security.sections!.find(({ id }) => id === "password")!.keys;
    const defaults: typeof items = policyKeys.map((key) => {
      const sensitive = isSensitiveConfigKey(key);
      const defaultValue = sensitive ? null : systemSettings.get(key)!.defaultValue;
      return {
        ...editMetadata,
        key,
        source: "default",
        value: defaultValue,
        defaultValue,
        configured: false,
        sensitive,
      };
    });
    const view = await renderGroup(true, defaults, security);
    try {
      expect(view.container.querySelectorAll('input[type="password"]')).toHaveLength(0);
      for (const name of [
        "Require an uppercase letter",
        "Require a lowercase letter",
        "Require a symbol",
      ]) {
        expect(screen.getByRole("switch", { name }).getAttribute("aria-checked")).toBe("false");
      }
      expect(view.input("Minimum user password length").value).toBe("8");
      expect(view.input("Password reuse limit").value).toBe("0");
      expect(view.input("Password lifetime in days").value).toBe("0");
      expect(screen.getAllByRole("button", { name: "Increase value" })).toHaveLength(3);
      expect(screen.getAllByRole("button", { name: "Decrease value" })).toHaveLength(3);
    } finally {
      view.close();
    }
  });

  it("keeps a typed 512 MB on blur and displays exactly 0.5 GB", async () => {
    const user = userEvent.setup();
    const view = await renderGroup(
      true,
      [{ ...items[0]!, key: storageMaxBytesSetting.key, value: 0, defaultValue: 0 }],
      limitsSettings,
    );
    try {
      await user.click(screen.getByText("MB"));
      const input = view.input("Managed file storage limit");
      await user.clear(input);
      await user.type(input, "512");
      await user.tab();
      expect(document.activeElement).not.toBe(input);
      expect(input.value).toBe("512");
      await user.click(screen.getByText("GB"));
      expect(input.value).toBe("0.5");
    } finally {
      view.close();
    }
  });

  it("keeps byte counts exact across unit changes and follows external values", async () => {
    const storage = (value: number) => [
      { ...items[0]!, key: storageMaxBytesSetting.key, value, defaultValue: 0 },
    ];
    const view = await renderGroup(true, storage(25 * 1024 ** 2), limitsSettings);
    try {
      const input = view.input("Managed file storage limit");
      expect(input.value).toBe("25");
      fireEvent.click(screen.getByText("GB"));
      expect(Number(input.value)).toBe(25 / 1024);
      fireEvent.click(screen.getByText("MB"));
      expect(input.value).toBe("25");
      expect(view.save().disabled).toBe(true);
      view.renderItems(storage(2 * 1024 ** 3));
      expect(input.value).toBe("2");
      view.renderItems(storage(50 * 1024 ** 2));
      expect(input.value).toBe("50");
      view.renderItems(storage(0));
      expect(input.value).toBe("0");
      expect(view.save().disabled).toBe(true);
    } finally {
      view.close();
    }
  });

  it("shows a Role lookup failure and retries without replacing the selection with a text field", async () => {
    const definition = defineSettingGroup({
      id: "security",
      labelKey: "settings.groups.security",
      settings: [mfaRequiredRolesSetting],
    });
    const messages = await loadAdminMessages("en-US");
    let failed = true;
    server.use(
      api.get("/api/roles/options", ({ response }) =>
        failed
          ? new Response(null, { status: 503 })
          : response(200).json({ items: [{ id: 1, name: "Reviewer", code: "reviewer" }] }),
      ),
    );
    const view = await renderGroup(
      true,
      [{ ...items[0]!, key: mfaRequiredRolesSetting.key, value: "reviewer", defaultValue: "" }],
      definition,
    );
    try {
      expect(screen.getByText(messages.system.roles.loading)).toBeDefined();
      const error = await screen.findByRole("alert");
      expect(error.textContent).toContain(messages.system.roles.loadFailed);
      expect(screen.queryByRole("textbox")).toBeNull();
      failed = false;
      fireEvent.click(within(error).getByRole("button", { name: messages.shell.retry }));
      expect(
        (await screen.findByRole("checkbox", { name: "Reviewer" })).getAttribute("aria-checked"),
      ).toBe("true");
      expect(view.save().disabled).toBe(true);
    } finally {
      view.close();
    }
  });

  it("saves only changed fields while displaying an invalid sibling and keeping sensitive values blank", async () => {
    const view = await renderGroup();
    try {
      expect(view.container.textContent).toContain("Invalid");
      expect(view.container.textContent).toContain(invalidRawValue);
      expect(view.input("Sign-in subtitle").value).toBe("");
      expect(view.input("Sign-in subtitle").placeholder).toContain("Configured");
      expect(view.save().disabled).toBe(true);

      fireEvent.input(view.input("Site name"), { target: { value: "  North Star  " } });
      await act(async () => view.save().click());

      await vi.waitFor(() => expect(calls).toHaveLength(1));
      const request = calls[0]!;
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
      fireEvent.input(view.input("Site name"), { target: { value: " " } });
      await act(async () => view.save().click());
      expect(view.input("Site name").getAttribute("aria-invalid")).toBe("true");
      expect(calls).toHaveLength(0);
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
      fireEvent.input(view.input("Site name"), { target: { value: "New brand draft" } });
      fireEvent.input(view.input("Sign-in subtitle"), { target: { value: "New private draft" } });

      const reset = view.resetItem("Site name");
      expect(reset?.textContent).toBe("Restore default");
      await confirmAgentAction(
        "Restore the default for Site name",
        "Remove the saved value for Site name",
        () => expect(calls).toHaveLength(0),
      );
      await vi.waitFor(() => expect(view.invalidate).toHaveBeenCalledOnce());

      expect(calls).toHaveLength(1);
      const request = calls[0]!;
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe("/api/settings/general/reset");
      await expect(request.json()).resolves.toEqual({ keys: [name] });
      expect(view.invalidate).toHaveBeenCalledOnce();

      view.renderItems(items);
      expect(view.input("Site name").value).toBe(siteNameSetting.defaultValue);
      expect(view.input("Sign-in subtitle").value).toBe("New private draft");
      expect(view.resetItem("Site name")).toBeNull();
      expect(view.save().disabled).toBe(false);
    } finally {
      view.close();
    }
  });

  it("asks for confirmation before restoring a group and clears its drafts on success", async () => {
    const view = await renderGroup();
    const alert = () => screen.getByRole("alertdialog");
    const dialogButton = (name: string) => within(alert()).getByRole("button", { name });
    try {
      fireEvent.input(view.input("Site name"), { target: { value: "Pending site change" } });
      await act(async () => view.resetGroup()!.click());
      expect(alert().textContent).toContain("Restore this group's defaults?");
      expect(calls).toHaveLength(0);
      const cancel = dialogButton("Cancel");
      await act(async () => cancel.click());
      expect(calls).toHaveLength(0);

      await act(async () => view.resetGroup()!.click());
      const confirm = dialogButton("Restore defaults");
      await act(async () => {
        confirm.click();
        await vi.waitFor(() => expect(view.invalidate).toHaveBeenCalledOnce());
      });

      const request = calls[0]!;
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe("/api/settings/general/reset");
      expect(await request.text()).toBe("");
      expect(view.invalidate).toHaveBeenCalledOnce();
      expect(view.input("Site name").value).toBe(siteNameSetting.defaultValue);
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
      expect(view.input("Audit Log retention days").value).toBe("180");

      fireEvent.input(view.input("Export file retention days"), { target: { value: "366" } });
      await act(async () => view.save().click());
      expect(view.input("Export file retention days").getAttribute("aria-invalid")).toBe("true");
      expect(calls).toHaveLength(0);

      fireEvent.input(view.input("Export file retention days"), { target: { value: "14" } });
      fireEvent.input(view.input("Audit Log retention days"), { target: { value: "0" } });
      await act(async () => view.save().click());
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      const request = calls[0]!;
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
      expect(view.input("Site name").disabled).toBe(true);
      expect(view.input("Sign-in subtitle").disabled).toBe(true);
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(view.resetItem("Sign-in subtitle")).toBeNull();
      expect(view.resetGroup()).toBeNull();
      expect(calls).toHaveLength(0);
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
      labelKey: "settings.fields.loginSubtitle.label",
      descriptionKey: "settings.fields.loginSubtitle.description",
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
      const textarea = screen.getByRole("textbox", { name: "Sign-in subtitle" });
      expect(textarea.tagName).toBe("TEXTAREA");
      const childRow = textarea.closest(".transition-opacity");
      expect(childRow?.className).toContain("opacity-60");

      const toggle = screen.getByRole("switch", { name: "Site name" });
      await act(async () => toggle.click());
      expect(childRow?.className).not.toContain("opacity-60");
    } finally {
      view.close();
    }
  });
});
