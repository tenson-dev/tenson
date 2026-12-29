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

import { agent, confirmAgentAction, performAgentAction } from "../../support/agent-confirmation";
import { catalogs } from "../../support/locales";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls, requestPaths } = await vi.hoisted(
  () => import("../../support/api-server"),
);
let unbind: () => void;
beforeEach(() => {
  unbind = bindTestRegionalPreferences();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  unbind();
});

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
  it.each([
    ["zh-CN", "确认吊销"],
    ["en-US", "Confirm revocation"],
    ["ja-JP", "失効を確定"],
  ] as const)(
    "shows the key prefix and confirms revocation through the personal API in %s",
    async (locale, confirm) => {
      const { credentials, permissions } = catalogs[locale];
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

      renderSettings(<ApiKeysPanel />, locale);
      expect(await screen.findByText("tak_qAYq4NxH…")).toBeTruthy();
      expect(screen.getByText("192.0.2.44")).toBeTruthy();
      expect(screen.getByText(credentials.active)).toBeTruthy();
      expect(screen.getByText(permissions[PERMISSIONS.SYSTEM_USER_LIST])).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: credentials.revoke }));
      expect(calls.some(({ method }) => method === "DELETE")).toBe(false);
      const dialog = await screen.findByRole("alertdialog");
      within(dialog).getByRole("button", { name: confirm });
      await confirmAgentAction(confirm, item.name, () => {
        expect(calls.some(({ method }) => method === "DELETE")).toBe(false);
      });
      await waitFor(() => expect(requestPaths("DELETE")).toEqual([`/api/me/api-keys/${item.id}`]));
      expect(await screen.findByText(credentials.revoked)).toBeTruthy();
    },
  );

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
    fireEvent.input(within(dialog).getByLabelText(/Key name/i), {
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
    const snapshot = JSON.stringify(agent.snapshot());
    expect(snapshot).not.toContain("tak_newkey12_secret_value");
    expect(snapshot).not.toContain(en.credentials.copyKey);
    expect(snapshot).not.toContain(en.credentials.keyCreated);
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
    const backup = { ...passkey, id: "backup" };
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
          passkeys: [backup, passkey],
          recoveryCodesRemaining: 4,
        }),
      ),
      api.patch("/api/me/mfa/webauthn/{id}", async ({ request, response }) => {
        passkey.name = (await request.json()).name;
        return response(200).json(passkey);
      }),
    );
    renderSettings(<MfaSecurityPanel readOnly={false} />);
    await screen.findByRole("button", { name: "Rename Laptop (#device)" });
    const labels = agent
      .snapshot()
      .filter((entry) => !entry.offPage)
      .map((entry) => entry.label);
    for (const name of [
      "Rename Laptop (#backup)",
      "Remove Laptop (#backup)",
      "Rename Laptop (#device)",
      "Remove Laptop (#device)",
    ]) {
      expect(
        labels.filter((label) => label === name),
        name,
      ).toHaveLength(1);
    }
    await performAgentAction({ ref: "Rename Laptop (#device)", action: "press" });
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
    await screen.findByRole("button", { name: "Rename Phone (#device)" });
    screen.getByRole("button", { name: "Rename Laptop (#backup)" });
    expect(requestPaths("PATCH")).toEqual(["/api/me/mfa/webauthn/device"]);
  });

  it("keeps TOTP setup secrets private while leaving the verification step available", async () => {
    const secret = "JBSWY3DPEHPK3PXP";
    server.use(
      api.get("/api/me/identities", ({ response }) =>
        response(200).json({ hasPassword: false, recentSso: true, identities: [], providers: [] }),
      ),
      api.get("/api/me/mfa", ({ response }) =>
        response(200).json({
          mfaEnabled: false,
          mfaRequired: false,
          policy: "optional",
          totp: { enabled: false, verifiedAt: null },
          passkeys: [],
          recoveryCodesRemaining: 0,
        }),
      ),
      api.post("/api/me/mfa/totp/setup", ({ response }) =>
        response(200).json({
          secret,
          issuer: "Tenson",
          accountName: "Alice",
          otpauthUri: `otpauth://totp/Tenson:Alice?secret=${secret}&issuer=Tenson`,
        }),
      ),
    );

    renderSettings(<MfaSecurityPanel readOnly={false} />);
    fireEvent.click(await screen.findByRole("button", { name: en.account.mfaSetupTotp }));
    fireEvent.click(await screen.findByRole("button", { name: en.account.mfaConfirmAction }));
    await screen.findByText(secret);
    screen.getByRole("img", { name: en.account.mfaTotpTitle });
    screen.getByRole("button", { name: en.account.mfaCopySecret });
    const snapshot = JSON.stringify(agent.snapshot());
    expect(snapshot).not.toContain(en.account.mfaCopySecret);
    expect(snapshot).not.toContain(secret);
    expect(snapshot).not.toContain("data:image");
    expect(snapshot).toContain(en.account.mfaVerifyAndEnable);
  });

  it.each([
    [
      "en-US",
      en.account.mfaDisableTotp,
      "Confirm deactivation",
      en.account.mfaDisableTotpPrompt,
      "/api/me/mfa/totp/disable",
    ],
    [
      "en-US",
      "Remove Laptop (#device)",
      "Confirm removal",
      'Removing passkey "Laptop"',
      "/api/me/mfa/webauthn/device/delete",
    ],
    [
      "zh-CN",
      "移除 Laptop (#device)",
      "确认移除",
      "移除通行密钥「Laptop」",
      "/api/me/mfa/webauthn/device/delete",
    ],
    [
      "ja-JP",
      "Laptop (#device)：削除",
      "削除を確定",
      "パスキー「Laptop」を削除",
      "/api/me/mfa/webauthn/device/delete",
    ],
  ] as const)(
    "requires confirmation in %s for %s even after recent SSO",
    async (locale, name, confirm, consequence, path) => {
      server.use(
        api.get("/api/me/identities", ({ response }) =>
          response(200).json({
            hasPassword: false,
            recentSso: true,
            identities: [],
            providers: [],
          }),
        ),
        api.get("/api/me/mfa", ({ response }) =>
          response(200).json({
            mfaEnabled: true,
            mfaRequired: false,
            policy: "optional",
            totp: { enabled: true, verifiedAt: "2026-12-01T12:00:00.000Z" },
            passkeys: ["backup", "device"].map((id) => ({
              id,
              name: "Laptop",
              deviceType: "singleDevice" as const,
              backedUp: false,
              transports: null,
              createdAt: "2026-12-01T12:00:00.000Z",
              lastUsedAt: null,
            })),
            recoveryCodesRemaining: 1,
          }),
        ),
        api.post("/api/me/mfa/totp/disable", ({ response }) =>
          response(200).json({ disabled: true }),
        ),
        api.post("/api/me/mfa/webauthn/{id}/delete", ({ response }) =>
          response(200).json({ deleted: true }),
        ),
      );
      renderSettings(<MfaSecurityPanel readOnly={false} />, locale);
      await screen.findByRole("button", { name });
      await performAgentAction({ ref: name, action: "press" });
      within(await screen.findByRole("dialog")).getByRole("button", { name: confirm });
      await confirmAgentAction(confirm, consequence, () =>
        expect(requestPaths("POST")).toEqual([]),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(requestPaths("POST")).toEqual([path]);
    },
  );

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
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Generate new codes" });
    await confirmAgentAction("Generate new codes", en.account.mfaRegenerateRecoveryPrompt, () =>
      expect(requestPaths("POST")).toEqual([]),
    );
    const copy = await screen.findByRole("button", { name: en.account.mfaCopyAllCodes });
    expect(requestPaths("POST")).toEqual(["/api/me/mfa/recovery-codes/regenerate"]);
    const snapshot = JSON.stringify(agent.snapshot());
    expect(snapshot).not.toContain("first");
    expect(snapshot).not.toContain("second");
    expect(snapshot).not.toContain(en.account.mfaCopyAllCodes);
    expect(snapshot).not.toContain(en.account.mfaRecoveryOnceTitle);
    fireEvent.click(copy);
    expect(write).toHaveBeenCalledWith("first\nsecond");
    await waitFor(() => expect(error).toHaveBeenCalledWith(en.system.dictionaries.copyFailed));
  });

  it("requires confirmation before unlinking an Identity Provider after password verification", async () => {
    const id = "a32d3778-aae8-4d14-94b1-96da86a24122";
    const passwords: unknown[] = [];
    server.use(
      api.get("/api/me/identities", ({ response }) =>
        response(200).json({
          hasPassword: true,
          recentSso: false,
          providers: [{ id: "company", name: "Company Directory" }],
          identities: [
            { id, provider: "company", enabled: true, createdAt: "2026-12-01T12:00:00.000Z" },
          ],
        }),
      ),
      api.post("/api/me/identities/{identityId}/unlink", async ({ request, response }) => {
        passwords.push(await request.json());
        return response(200).json({ unlinked: true });
      }),
    );
    renderSettings(<ExternalIdentitiesPanel />);
    fireEvent.click(await screen.findByRole("button", { name: en.credentials.unlink }));
    fireEvent.input(await screen.findByLabelText(/Current password/, { selector: "input" }), {
      target: { value: "current" },
    });
    const dialog = agent.snapshot().find((entry) => entry.component === "dialog" && entry.open);
    await confirmAgentAction(
      { ref: dialog!.ref, action: "press", args: ["Confirm unlink"] },
      "can no longer sign in with this identity",
      () => expect(requestPaths("POST")).toEqual([]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(requestPaths("POST")).toEqual([`/api/me/identities/${id}/unlink`]);
    expect(passwords).toEqual([{ currentPassword: "current" }]);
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
