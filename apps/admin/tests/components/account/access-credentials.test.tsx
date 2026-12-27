// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { toast } from "@tenson/ui/components/toast";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiKeysPanel } from "@/components/account/api-keys-panel";
import { ExternalIdentitiesPanel } from "@/components/account/external-identities";
import { MfaSecurityPanel } from "@/components/account/mfa-security-panel";
import en from "@/i18n/messages/en-US";
import ja from "@/i18n/messages/ja-JP";
import zh from "@/i18n/messages/zh-CN";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
let unbind: () => void;
beforeEach(() => {
  unbind = bindTestRegionalPreferences();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  unbind();
});

const catalogs = { "en-US": en, "zh-CN": zh, "ja-JP": ja };
function renderSettings(children: ReactNode, locale: keyof typeof catalogs = "en-US") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (timeZone: string) => (
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale={locale} messages={catalogs[locale]} timeZone={timeZone}>
        {children}
      </IntlProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(view("UTC"));
  return (timeZone: string) => rerender(view(timeZone));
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

  it.each([
    ["zh-CN", "请输入令牌名称"],
    ["en-US", "Enter a key name."],
    ["ja-JP", "キー名を入力してください。"],
  ] as const)("localizes a blank API Key name on blur in %s", async (locale, message) => {
    server.use(
      api.get("/api/me/api-keys", ({ response }) =>
        response(200).json({ items: [], grantablePermissions: [PERMISSIONS.SYSTEM_USER_LIST] }),
      ),
    );
    const t = catalogs[locale].credentials;
    renderSettings(<ApiKeysPanel />, locale);
    await screen.findByText(t.noKeys);
    fireEvent.click(screen.getByRole("button", { name: t.createKey }));
    const dialog = within(await screen.findByRole("dialog"));
    const name = dialog.getByRole("textbox", { name: t.keyName });
    fireEvent.focus(name);
    fireEvent.blur(name);
    await dialog.findByText(message);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    fireEvent.input(name, { target: { value: "Reporting" } });
    fireEvent.blur(name);
    await waitFor(() => expect(dialog.queryByText(message)).toBeNull());
  });

  it("closes a new API Key with its default expiration without asking to discard changes", async () => {
    server.use(
      api.get("/api/me/api-keys", ({ response }) =>
        response(200).json({ items: [], grantablePermissions: [PERMISSIONS.SYSTEM_USER_LIST] }),
      ),
    );
    renderSettings(<ApiKeysPanel />);
    await screen.findByText(en.credentials.noKeys);
    fireEvent.click(screen.getByRole("button", { name: en.credentials.createKey }));
    const dialog = within(await screen.findByRole("dialog"));
    dialog.getByText(/^Expires /);
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("groups API Key permissions under one AI Agent heading with a single select-all action", async () => {
    const grantablePermissions = [
      PERMISSIONS.AGENT,
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.AGENT_CODE_EXECUTE,
    ];
    server.use(
      api.get("/api/me/api-keys", ({ response }) =>
        response(200).json({ items: [], grantablePermissions }),
      ),
    );
    renderSettings(<ApiKeysPanel />);
    await screen.findByText(en.credentials.noKeys);
    fireEvent.click(screen.getByRole("button", { name: en.credentials.createKey }));

    const dialog = within(await screen.findByRole("dialog"));
    const group = within(dialog.getByRole("group", { name: en.permissions[PERMISSIONS.AGENT] }));
    expect(group.getAllByRole("checkbox")).toHaveLength(3);
    fireEvent.click(dialog.getByRole("button", { name: en.credentials.createKey }));
    await dialog.findByText(en.validation.apiKeyPermissionsRequired);
    const label = group.getByText(en.permissions[PERMISSIONS.AGENT_CHAT], { selector: "label" });
    expect(label.closest('[data-invalid="true"] fieldset.text-foreground')).not.toBeNull();
    fireEvent.click(group.getByRole("button", { name: en.credentials.selectAll }));
    expect(group.getAllByRole("checkbox", { checked: true })).toHaveLength(3);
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
        createdBody = await request.json();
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

    const changeTimeZone = renderSettings(<ApiKeysPanel />);
    const createTrigger = await screen.findByRole("button", { name: "Create key" });
    await waitFor(() => expect((createTrigger as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(createTrigger);

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: en.credentials.expiryPreset7d }));
    const expiration = within(dialog).getByText(/^Expires /).textContent;
    changeTimeZone("Asia/Singapore");
    expect(within(dialog).getByText(/^Expires /).textContent).toBe(expiration);
    fireEvent.change(within(dialog).getByLabelText(/Key name/i), {
      target: { value: "CI Deploy" },
    });
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search permissions…" }), {
      target: { value: "role" },
    });
    expect(
      within(dialog).queryByRole("checkbox", {
        name: en.permissions[PERMISSIONS.SYSTEM_USER_LIST],
      }),
    ).toBeNull();
    const roleCheckbox = within(dialog).getByRole("checkbox", {
      name: en.permissions[PERMISSIONS.SYSTEM_ROLE_LIST],
    });
    fireEvent.click(roleCheckbox);

    fireEvent.click(within(dialog).getByRole("button", { name: "Create key" }));

    expect(await screen.findByText("tak_newkey12_secret_value")).toBeTruthy();
    expect(screen.getAllByText(en.credentials.copyNow)).toHaveLength(1);
    expect(createdBody?.name).toBe("CI Deploy");
    expect(createdBody?.permissions).toEqual([PERMISSIONS.SYSTEM_ROLE_LIST]);
    expect(typeof createdBody?.expiresAt).toBe("string");
  });

  it("protects a Passkey rename draft and saves the trimmed name after continuing", async () => {
    const passkey = {
      id: "device",
      name: "Laptop",
      deviceType: "singleDevice" as const,
      backedUp: false,
      transports: null,
      createdAt: "2026-12-01T12:00:00.000Z",
      lastUsedAt: null,
    };
    server.use(
      api.get("/api/me/identities", ({ response }) =>
        response(200).json({ hasPassword: true, recentSso: false, identities: [], providers: [] }),
      ),
      api.get("/api/me/mfa", ({ response }) =>
        response(200).json({
          mfaEnabled: true,
          mfaRequired: false,
          policy: "optional",
          totp: { enabled: false, verifiedAt: null },
          passkeys: [passkey],
          recoveryCodesRemaining: 4,
        }),
      ),
      api.patch("/api/me/mfa/webauthn/{id}", async ({ request, response }) => {
        passkey.name = (await request.json()).name;
        return response(200).json(passkey);
      }),
    );
    renderSettings(<MfaSecurityPanel readOnly={false} />);
    fireEvent.click(await screen.findByRole("button", { name: en.account.mfaPasskeyRename }));
    const dialog = within(await screen.findByRole("dialog"));
    const input = dialog.getByRole<HTMLInputElement>("textbox", {
      name: en.account.mfaPasskeyNameLabel,
    });
    expect(input.value).toBe("Laptop");
    fireEvent.input(input, { target: { value: "  Phone  " } });
    fireEvent.click(dialog.getByRole("button", { name: en.account.mfaCancelSetup }));
    const confirm = within(await screen.findByRole("alertdialog"));
    expect(calls.some((request) => request.method === "PATCH")).toBe(false);
    fireEvent.click(confirm.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(input.value).toBe("  Phone  ");
    fireEvent.click(dialog.getByRole("button", { name: en.account.mfaSaveName }));
    await screen.findByText("Phone");
    expect(
      calls
        .filter((request) => request.method === "PATCH")
        .map((request) => new URL(request.url).pathname),
    ).toEqual(["/api/me/mfa/webauthn/device"]);
  });

  it("reports a clipboard failure when copying Recovery Codes", async () => {
    server.use(
      api.get("/api/me/identities", ({ response }) =>
        response(200).json({ hasPassword: false, recentSso: true, identities: [], providers: [] }),
      ),
      api.get("/api/me/mfa", ({ response }) =>
        response(200).json({
          mfaEnabled: true,
          mfaRequired: false,
          policy: "optional",
          totp: { enabled: true, verifiedAt: "2026-12-01T12:00:00.000Z" },
          passkeys: [],
          recoveryCodesRemaining: 1,
        }),
      ),
      api.post("/api/me/mfa/recovery-codes/regenerate", ({ response }) =>
        response(200).json({ recoveryCodes: ["first", "second"] }),
      ),
    );
    const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Denied"));
    const error = vi.spyOn(toast, "error");
    renderSettings(<MfaSecurityPanel readOnly={false} />);
    const regenerate = { name: en.account.mfaRecoveryRegenerate };
    fireEvent.click(await screen.findByRole("button", regenerate));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", regenerate));
    fireEvent.click(await screen.findByRole("button", { name: en.account.mfaCopyAllCodes }));
    expect(write).toHaveBeenCalledWith("first\nsecond");
    await waitFor(() => expect(error).toHaveBeenCalledWith(en.system.dictionaries.copyFailed));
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
