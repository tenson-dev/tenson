// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { buildTree, PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, vi } from "vitest";

import { RoleFormDialog } from "@/components/system/role-form-dialog";
import type { PermissionCatalogItem, RoleItem } from "@/components/system/role-matrix";
import enUS from "@/i18n/messages/en-US";

const root = {
  id: 1,
  parentId: null,
  code: PERMISSIONS.SYSTEM,
  name: "System",
  icon: null,
  routeKey: null,
  type: "DIR",
  sortOrder: 1,
} satisfies PermissionCatalogItem;
const tree = buildTree<PermissionCatalogItem>([
  root,
  { ...root, id: 2, parentId: 1, code: PERMISSIONS.SYSTEM_ROLE_LIST, type: "MENU" },
  { ...root, id: 3, parentId: 1, code: PERMISSIONS.SYSTEM_USER_LIST, type: "MENU" },
]);
const role: RoleItem = {
  id: 7,
  name: "Operator",
  code: "operator",
  dataScope: "CUSTOM",
  customDeptIds: [23],
  permissionCodes: [PERMISSIONS.SYSTEM_ROLE_LIST],
  userCount: 12,
  status: "active",
  createdAt: "",
  updatedAt: "",
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function open(clone = false) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(role));
  vi.stubGlobal("fetch", fetch);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterContextProvider router={router}>
        <IntlProvider messages={enUS} locale="en-US">
          <RoleFormDialog
            open
            editingRole={clone ? null : role}
            cloneSource={clone ? { ...role, code: SUPER_ADMIN_ROLE_CODE } : null}
            deptNames={new Map([[23, "North"]])}
            deptTreeOptions={[{ id: 23, parentId: null, name: "North" }]}
            permissionTree={tree}
            heldPermSet={new Set([PERMISSIONS.SYSTEM, PERMISSIONS.SYSTEM_ROLE_LIST])}
            isSuperAdmin={clone}
            onOpenChange={vi.fn()}
          />
        </IntlProvider>
      </RouterContextProvider>
    </QueryClientProvider>,
  );
  return fetch;
}
function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
}
it("keeps disabled Permissions unchanged and shows a named diff before PATCH", async () => {
  const fetch = open();
  const parent = screen.getByRole("checkbox", { name: /System administration/ });
  expect(parent.getAttribute("aria-checked")).toBe("mixed");
  fireEvent.click(screen.getByText("Select visible"));
  expect(parent.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("checkbox", { name: /Users/ }).getAttribute("aria-checked")).toBe(
    "false",
  );
  fireEvent.click(screen.getByRole("checkbox", { name: /North/ }));
  submit();
  const review = await screen.findByRole("alertdialog");
  expect(fetch).not.toHaveBeenCalled();
  expect(review.textContent).toContain("North");
  expect(review.textContent).toContain("System administration");
  expect(review.textContent).toContain("12");
  fireEvent.click(within(review).getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  const request = new Request(fetch.mock.calls[0]![0]);
  expect(request.method).toBe("PATCH");
  expect(await request.json()).toMatchObject({
    customDeptIds: [],
    permissionCodes: [PERMISSIONS.SYSTEM_ROLE_LIST, PERMISSIONS.SYSTEM],
  });
});
it("saves a name-only change without confirming or rewriting authorization", async () => {
  const fetch = open();
  fireEvent.input(document.querySelector("#role-name")!, { target: { value: "Renamed" } });
  submit();
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  expect(await new Request(fetch.mock.calls[0]![0]).json()).toEqual({ name: "Renamed" });
});
it("creates a clone of the protected Role through the existing POST", async () => {
  const fetch = open(true);
  expect(document.querySelector<HTMLInputElement>("#role-name")?.value).toBe("Operator (Copy)");
  const code = document.querySelector<HTMLInputElement>("#role-code")!;
  expect(code.value).toBe("");
  fireEvent.input(code, { target: { value: "copied" } });
  submit();
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  const request = new Request(fetch.mock.calls[0]![0]);
  expect(request.method).toBe("POST");
  expect(new URL(request.url).pathname).toBe("/api/roles");
  expect(await request.json()).toMatchObject({
    code: "copied",
    dataScope: "ALL",
    customDeptIds: [],
    permissionCodes: [
      PERMISSIONS.SYSTEM,
      PERMISSIONS.SYSTEM_ROLE_LIST,
      PERMISSIONS.SYSTEM_USER_LIST,
    ],
  });
});
