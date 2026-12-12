// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createAgent } from "@ui-sdk/react/agent";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { act, createRef } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AdminDataTable } from "@/components/admin-data-table";
import { ServerDataTable, type ServerTableSelectionHandle } from "@/components/server-data-table";
import { defineTableSearch, positiveIntFilter, stringFilter } from "@/lib/table-search";

const columns = [
  { accessorKey: "name", header: "Name", minSize: 60, maxSize: 240 },
  { accessorKey: "department", header: "Department" },
] as const;
const rows = [{ name: "Ada", department: "Engineering" }];
const parts = {
  content: '[data-slot="data-table-content"]',
  options: 'button[aria-haspopup="dialog"]',
  root: '[data-slot="data-table"]',
  resize: '[data-slot="data-table-resizer"][aria-label="Resize Name column"]',
};

function Table() {
  return (
    <AdminDataTable
      columns={columns}
      data={rows}
      enableColumnResizing
      locale="en"
      showViewOptions
    />
  );
}

function storedView(density: "compact" | "comfortable") {
  return JSON.stringify({
    version: 1,
    columnOrder: ["retired", "department", "name"],
    columnSizing: { retired: 500, name: 400 },
    columnVisibility: { retired: false },
    density,
  });
}

function makeRouter(
  session: { impersonatedBy: string | null; userId: string; sessionId: string },
  component = Table,
) {
  const root = createRootRouteWithContext<{ session: typeof session }>()();
  const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
  const users = createRoute({
    getParentRoute: () => dashboard,
    path: "/system/users",
    component,
  });
  return createRouter({
    context: { session },
    history: createMemoryHistory({ initialEntries: ["/system/users"] }),
    routeTree: root.addChildren([dashboard.addChildren([users])]),
  });
}

const agent = createAgent();
const search = defineTableSearch({
  sortBy: ["name"],
  filters: { keyword: stringFilter, deptId: positiveIntFilter, status: stringFilter },
  columnFilters: ["status"],
});
const alice = { id: "a", name: "Alice", protected: false };
const bob = { id: "b", name: "Bob", protected: false };
const protectedUser = { id: "c", name: "Carol", protected: true };

const selectionRef = createRef<ServerTableSelectionHandle>();

function SelectableTable({
  data = [alice, protectedUser],
  params = {},
}: {
  data?: (typeof alice)[];
  params?: Record<string, unknown>;
} = {}) {
  return (
    <ServerDataTable
      columns={[{ accessorKey: "name", header: "姓名" }]}
      data={data}
      errorMessage=""
      getRowId={(row) => row.id}
      isError={false}
      loading={false}
      onRetry={() => {}}
      selection={{
        ref: selectionRef,
        canSelect: (row) => !row.protected,
        selectRowLabel: (row) => "选择 " + row.name,
        actions: ({ selectedRows }) => (
          <output>{selectedRows.map((row) => row.name).join(",")}</output>
        ),
      }}
      tableState={search.createControls(params, () => {}).tableState}
      total={3}
    />
  );
}

describe("AdminDataTable view and selection lifecycle", () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    window.localStorage.clear();
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    container.remove();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  const anonymousKey = "tanstack-admin:table-view:v1:anonymous:%2F";
  const routeKey = (user: string) =>
    "tanstack-admin:table-view:v1:user:" + user + ":%2Fsystem%2Fusers";
  const density = () => container.querySelector(parts.root)?.getAttribute("data-density");
  const selected = () => container.querySelector("output")?.textContent;

  it("selects only available rows, keeps their latest values across pages and clears on changed filters", async () => {
    const mount = createRoot(container);
    root = mount;
    const render = (data: (typeof alice)[], params: Record<string, unknown> = {}) =>
      act(async () =>
        mount.render(
          <UiLocaleProvider locale="zh-CN">
            <SelectableTable data={data} params={params} />
          </UiLocaleProvider>,
        ),
      );
    const selectPage = () =>
      act(async () =>
        container.querySelector<HTMLButtonElement>('thead [role="checkbox"]')!.click(),
      );
    await render([alice, protectedUser]);
    const labels = agent
      .snapshot()
      .filter((item) => !item.offPage)
      .map((item) => item.label);
    expect(labels.every(Boolean)).toBe(true);
    expect(labels).toEqual(expect.arrayContaining(["全选本页可选行", "选择 Alice", "选择 Carol"]));
    // 先让 React 提交受控值，再等待 ui-sdk 回读勾选状态。
    let change!: ReturnType<typeof agent.act>;
    await act(async () => {
      change = agent.act({ steps: [{ ref: "选择 Alice", action: "setChecked", args: [true] }] });
    });
    const result = await change;
    expect(result.ok, result.error?.message).toBe(true);
    expect(selected()).toBe("Alice");
    expect(container.querySelector('thead [role="checkbox"]')?.getAttribute("aria-checked")).toBe(
      "true",
    );
    await render([bob], { page: 2 });
    expect(selected()).toBe("Alice");
    await selectPage();
    expect(selected()).toBe("Alice,Bob");
    await render([{ ...alice, name: "Updated" }, protectedUser], { pageSize: 10, sortBy: "name" });
    expect(selected()).toBe("Updated,Bob");
    await render([{ ...bob, protected: true }], { page: 2 });
    expect(selected()).toBe("Updated");
    expect(window.localStorage.length).toBe(0);
    for (const params of [
      { keyword: "A" },
      { keyword: "A", status: "active" },
      { deptId: 4 },
      {},
    ]) {
      await render([alice, protectedUser], params);
      expect(selected()).toBeUndefined();
      await selectPage();
      expect(selected()).toBe("Alice");
    }
  });

  it("removes only a committed row by stable ID even after the page has refreshed without it", async () => {
    const mount = createRoot(container);
    root = mount;
    await act(async () => mount.render(<SelectableTable data={[alice, bob]} />));
    await act(async () =>
      container.querySelector<HTMLButtonElement>('thead [role="checkbox"]')!.click(),
    );
    expect(selected()).toBe("Alice,Bob");
    await act(async () => mount.render(<SelectableTable data={[bob]} />));
    expect(selected()).toBe("Alice,Bob");
    await act(async () => selectionRef.current!.removeRow(alice.id));
    expect(selected()).toBe("Bob");
  });

  it("discards selections when the User or Impersonation Session changes", async () => {
    const initial = { userId: "first", sessionId: "s1", impersonatedBy: null };
    const router = makeRouter(initial, SelectableTable);
    await router.load();
    const mount = createRoot(container);
    root = mount;
    await act(async () => mount.render(<RouterProvider router={router} />));
    for (const session of [
      { userId: "second", sessionId: "s2", impersonatedBy: null },
      { userId: "second", sessionId: "s3", impersonatedBy: "first" },
      { userId: "second", sessionId: "s4", impersonatedBy: "first" },
      initial,
    ]) {
      await act(async () =>
        container.querySelector<HTMLButtonElement>('thead [role="checkbox"]')!.click(),
      );
      expect(selected()).toBe("Alice");
      await act(async () => {
        router.update({ context: { session } });
        await router.invalidate();
      });
      expect(selected()).toBeUndefined();
    }
  });

  async function chooseOption(label: string) {
    const openOptions = container.querySelector<HTMLButtonElement>(parts.options)!;
    if (openOptions.getAttribute("aria-expanded") !== "true")
      await act(async () => openOptions.click());

    const option = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === label,
    );
    expect(option).toBeDefined();
    await act(async () => option!.click());
  }

  it("hydrates the default markup, restores without rewriting, stores after mouseup and removes on reset", async () => {
    const restore = storedView("compact");
    window.localStorage.setItem(anonymousKey, restore);
    container.innerHTML = renderToString(<Table />);
    expect(density()).toBe("default");
    expect(container.querySelector("thead th")?.textContent).toBe("Name");

    const onRecoverableError = vi.fn();
    const warn = vi.spyOn(console, "error");
    try {
      await act(async () => {
        root = hydrateRoot(container, <Table />, { onRecoverableError });
      });
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
    expect(density()).toBe("compact");
    expect(container.querySelector("thead th")?.textContent).toBe("Department");
    const content = container.querySelector<HTMLElement>(parts.content)!;
    expect(content.style.getPropertyValue("--data-table-column-name-width")).toBe("240");
    expect(window.localStorage.getItem(anonymousKey)).toBe(restore);

    const handle = container.querySelector(parts.resize)!;
    await act(async () => {
      handle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 200 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 20 }));
    });
    expect(content.style.getPropertyValue("--data-table-column-name-width")).toBe("60");
    expect(window.localStorage.getItem(anonymousKey)).toBe(restore);

    await act(async () => {
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 20 }));
    });
    expect(JSON.parse(window.localStorage.getItem(anonymousKey)!)).toEqual({
      version: 1,
      density: "compact",
      columnOrder: ["department", "name"],
      columnSizing: { name: 60 },
      columnVisibility: {},
    });

    await chooseOption("Reset view");
    expect(density()).toBe("default");
    expect(window.localStorage.getItem(anonymousKey)).toBeNull();
  });

  it("restores each User's view and discards transient views when an Impersonation changes", async () => {
    const operator = { userId: "operator", sessionId: "operator-session", impersonatedBy: null };
    const target = { userId: "target", sessionId: "target-session", impersonatedBy: null };
    const operatorView = storedView("comfortable");
    const targetView = storedView("compact");
    window.localStorage.setItem(routeKey(operator.userId), operatorView);
    window.localStorage.setItem(routeKey(target.userId), targetView);
    const router = makeRouter(operator);
    await router.load();
    const app = <RouterProvider router={router} />;
    const mount = createRoot(container);
    root = mount;
    await act(async () => mount.render(app));
    expect(density()).toBe("comfortable");

    async function useSession(session: Parameters<typeof makeRouter>[0]) {
      await act(async () => {
        router.update({ context: { session } });
        await router.invalidate();
      });
    }

    await useSession({ ...target, sessionId: "impersonation-1", impersonatedBy: operator.userId });
    expect(density()).toBe("default");
    await chooseOption("Compact");
    expect(density()).toBe("compact");
    await chooseOption("Reset view");
    expect(density()).toBe("default");
    await chooseOption("Comfortable");
    expect(density()).toBe("comfortable");

    await useSession({ ...target, sessionId: "impersonation-2", impersonatedBy: operator.userId });
    expect(density()).toBe("default");
    await useSession(operator);
    expect(density()).toBe("comfortable");
    await useSession(target);
    expect(density()).toBe("compact");
    expect(window.localStorage.getItem(routeKey(operator.userId))).toBe(operatorView);
    expect(window.localStorage.getItem(routeKey(target.userId))).toBe(targetView);
    expect(window.localStorage.length).toBe(2);
  });
});
