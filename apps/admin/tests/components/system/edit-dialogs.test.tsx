// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { cleanup, render as renderView, fireEvent } from "@testing-library/react";
import { act, type ReactElement } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ConfigFormDialog, type SystemConfigItem } from "@/components/system/config-form-dialog";
import { DictTypeFormDialog, type DictTypeItem } from "@/components/system/dictionary-modals";
import { loadAdminMessages } from "@/i18n/messages";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

async function saveEdit(
  dialog: ReactElement,
  selector: string,
  value: string,
  saved: DictTypeItem | SystemConfigItem,
) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const client = new QueryClient();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(saved));
  vi.stubGlobal("fetch", fetch);
  const messages = await loadAdminMessages("en-US");
  try {
    renderView(
      <QueryClientProvider client={client}>
        <RouterContextProvider router={router}>
          <IntlProvider locale="en-US" messages={messages}>
            {dialog}
          </IntlProvider>
        </RouterContextProvider>
      </QueryClientProvider>,
    );
    const input = document.querySelector<HTMLInputElement>(selector)!;
    fireEvent.input(input, { target: { value } });
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click(),
    );
    expect(fetch).toHaveBeenCalledOnce();
    const request = new Request(fetch.mock.calls[0]![0]);
    expect(request.method).toBe("PATCH");
    return { path: new URL(request.url).pathname, body: await request.json() };
  } finally {
    cleanup();
    client.clear();
  }
}

const timestamps = { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };

it("submits only the edited Dictionary translation, preserving the other Locale", async () => {
  const editing: DictTypeItem = {
    ...timestamps,
    id: 12,
    code: "workflow",
    name: "流程",
    status: "active",
    itemCount: 0,
    translations: { "en-US": "Flow", "ja-JP": "手順" },
    remark: null,
  };
  const change = await saveEdit(
    <DictTypeFormDialog open editing={editing} onOpenChange={vi.fn()} />,
    "#dict-type-translation-en-US",
    "  Workflow  ",
    { ...editing, translations: { ...editing.translations, "en-US": "Workflow" } },
  );
  expect(change).toEqual({
    path: "/api/dictionaries/12",
    body: { name: "流程", status: "active", translations: { "en-US": "Workflow" }, remark: null },
  });
});

it("leaves a masked System Config value untouched when editing its name", async () => {
  const editing: SystemConfigItem = {
    ...timestamps,
    id: 25,
    configKey: "custom.token",
    name: "Token",
    configValue: "******",
    isBuiltin: false,
    isSensitive: true,
    managedGroup: null,
    remark: null,
    updatedBy: null,
    updatedByName: null,
    updatedByArchived: false,
  };
  const change = await saveEdit(
    <ConfigFormDialog open editing={editing} onOpenChange={vi.fn()} />,
    "#cfg-name",
    "  New name  ",
    { ...editing, name: "New name" },
  );
  expect(change).toEqual({
    path: "/api/configs/25",
    body: { name: "New name", configKey: "custom.token", isBuiltin: false, remark: null },
  });
});
