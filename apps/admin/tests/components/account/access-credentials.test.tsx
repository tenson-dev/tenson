// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PERMISSIONS } from "@workspace/shared";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiKeysPanel } from "@/components/account/api-keys-panel";
import { ExternalIdentitiesPanel } from "@/components/account/external-identities";
import en from "@/i18n/messages/en-US";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
let unbind: () => void;
beforeEach(() => {
  unbind = bindTestRegionalPreferences();
});
afterEach(() => {
  cleanup();
  unbind();
});

function renderSettings(children: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        {children}
      </IntlProvider>
    </QueryClientProvider>,
  );
}

describe("Access and sign-in settings", () => {
  it("shows the key prefix and confirms revocation through the personal API", async () => {
    const item = {
      id: "7c1de4a9-ab31-4a7d-9dea-34283c1d35fa",
      name: "Reporting",
      prefix: "tak_qAYq4NxH",
      permissions: [PERMISSIONS.SYSTEM_USER_LIST],
      createdAt: "2026-12-01T12:00:00.000Z",
      expiresAt: "2099-12-01T12:00:00.000Z",
      lastUsedAt: "2026-12-02T12:00:00.000Z",
      lastUsedIp: "192.0.2.44",
      revokedAt: null as string | null,
    };
    server.use(
      api.get("/api/me/api-keys", ({ response }) =>
        response(200).json({
          items: [item],
          grantablePermissions: item.permissions,
        }),
      ),
      api.delete("/api/me/api-keys/{keyId}", ({ response }) => {
        item.revokedAt = "2026-12-03T12:00:00.000Z";
        return response(200).json(item);
      }),
    );

    renderSettings(<ApiKeysPanel />);
    expect(await screen.findByText("tak_qAYq4NxH…")).toBeTruthy();
    expect(screen.getByText("192.0.2.44")).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText(en.permissions[PERMISSIONS.SYSTEM_USER_LIST])).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke key" }));
    expect(calls.some(({ method }) => method === "DELETE")).toBe(false);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoke key" }));
    await waitFor(() =>
      expect(
        calls.filter(({ method }) => method === "DELETE").map(({ url }) => new URL(url).pathname),
      ).toEqual([`/api/me/api-keys/${item.id}`]),
    );
    expect(await screen.findByText("Revoked")).toBeTruthy();
  });

  it("creates an API key with preset expiration and searchable grouped permissions", async () => {
    let createdBody: Record<string, unknown> | undefined;
    server.use(
      api.get("/api/me/api-keys", ({ response }) =>
        response(200).json({
          items: [],
          grantablePermissions: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_ROLE_LIST],
        }),
      ),
      api.post("/api/me/api-keys", async ({ request, response }) => {
        createdBody = (await request.json()) as Record<string, unknown>;
        return response(201).json({
          id: "8d2ef5b0-bc42-4b8e-a0eb-45394d2e460b",
          name: String(createdBody.name),
          prefix: "tak_newkey12",
          permissions: createdBody.permissions as string[],
          createdAt: "2026-12-01T12:00:00.000Z",
          expiresAt: String(createdBody.expiresAt),
          lastUsedAt: null,
          lastUsedIp: null,
          revokedAt: null,
          token: "tak_newkey12_secret_value",
        });
      }),
    );

    renderSettings(<ApiKeysPanel />);
    const createTrigger = await screen.findByRole("button", { name: "Create key" });
    await waitFor(() => expect((createTrigger as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(createTrigger);

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/Key name/i), {
      target: { value: "CI Deploy" },
    });
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search permissions…" }), {
      target: { value: "role" },
    });
    expect(
      within(dialog).queryByLabelText(en.permissions[PERMISSIONS.SYSTEM_USER_LIST]),
    ).toBeNull();
    const roleCheckbox = within(dialog).getByLabelText(
      en.permissions[PERMISSIONS.SYSTEM_ROLE_LIST],
    );
    fireEvent.click(roleCheckbox);

    fireEvent.click(within(dialog).getByRole("button", { name: "Create key" }));

    expect(await screen.findByText("tak_newkey12_secret_value")).toBeTruthy();
    expect(createdBody?.name).toBe("CI Deploy");
    expect(createdBody?.permissions).toEqual([PERMISSIONS.SYSTEM_ROLE_LIST]);
    expect(typeof createdBody?.expiresAt).toBe("string");
  });

  it("disables unlinking the final enabled Identity Provider without a local password", async () => {
    server.use(
      api.get("/api/me/identities", ({ response }) =>
        response(200).json({
          hasPassword: false,
          recentSso: true,
          providers: [{ id: "company", name: "Company Directory" }],
          identities: [
            {
              id: "a32d3778-aae8-4d14-94b1-96da86a24122",
              provider: "company",
              enabled: true,
              createdAt: "2026-12-01T12:00:00.000Z",
            },
          ],
        }),
      ),
    );
    renderSettings(<ExternalIdentitiesPanel />);
    expect(await screen.findByText("Company Directory")).toBeTruthy();
    const unlink = screen.getByRole<HTMLButtonElement>("button", { name: "Unlink identity" });
    expect(unlink.disabled).toBe(true);
    expect(screen.getByText(en.credentials.lastSignInMethodHint)).toBeTruthy();
  });
});
