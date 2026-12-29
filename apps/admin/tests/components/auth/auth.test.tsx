// @vitest-environment happy-dom
import { startAuthentication } from "@simplewebauthn/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { Toaster } from "@tenson/ui/components/toast";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAgent } from "@ui-sdk/react/agent";
import { act, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en-US";
import { Route as Login } from "@/routes/_auth/login";
import { Route as Setup } from "@/routes/_auth/mfa-setup";
import { Route as Reset } from "@/routes/_auth/reset-password";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
vi.mock("@simplewebauthn/browser", () => ({ startAuthentication: vi.fn() }));

beforeEach(() => bindTestRegionalPreferences());

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const agent = createAgent();
const t = en.auth;
const config = { mailConfigured: true, captcha: { provider: "none", siteKey: null } } as const;

function show(page: ReactNode, url = "/") {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const navigate = vi.spyOn(router, "navigate").mockResolvedValue(undefined);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterContextProvider router={router}>
        <IntlProvider locale="en-US" messages={en} timeZone="UTC">
          {page}
          <Toaster />
        </IntlProvider>
      </RouterContextProvider>
    </QueryClientProvider>,
  );
  return navigate;
}

function login() {
  server.use(api.get("/api/auth/sso/providers", ({ response }) => response(200).json([])));
  vi.spyOn(Login, "useSearch").mockReturnValue({});
  vi.spyOn(Login, "useLoaderData").mockReturnValue(config);
  vi.spyOn(Login, "useRouteContext").mockReturnValue({
    publicSettings: { loginSubtitle: "" },
  } as ReturnType<typeof Login.useRouteContext>);
  const Page = Login.options.component!;
  return show(<Page />);
}

function fill(label: string, value: string) {
  fireEvent.input(screen.getByLabelText(label, { exact: false, selector: "input" }), {
    target: { value },
  });
}

function submitLogin() {
  fill(t.username, "  alice  ");
  fill(t.password, "Secret123!");
  fireEvent.click(screen.getByRole("button", { name: t.signIn }));
}

it("keeps blank credentials local and shows both validation messages", async () => {
  login();
  fireEvent.click(screen.getByRole("button", { name: t.signIn }));
  await screen.findByText(en.validation.usernameRequired);
  await screen.findByText(en.validation.passwordRequired);
  expect(calls.filter((r) => r.method === "POST")).toEqual([]);
});

it.each([
  [401, "Invalid username or password"],
  [429, "Too many requests. Try again later."],
] as const)("shows the sign-in error for HTTP %i without navigating", async (status, message) => {
  const bodies: unknown[] = [];
  server.use(
    api.post("/api/auth/sign-in", async ({ request }) => {
      bodies.push(await request.json());
      return Response.json(
        { message },
        { status, headers: status === 429 ? { "Retry-After": "30" } : undefined },
      );
    }),
  );
  const navigate = login();
  submitLogin();
  expect((await screen.findByText(message, { selector: '[role="alert"]' })).textContent).toBe(
    message,
  );
  expect(bodies).toEqual([{ username: "alice", password: "Secret123!" }]);
  expect(navigate).not.toHaveBeenCalled();
});

it("keeps the challenge after a cancelled passkey and verifies the TOTP before signing in", async () => {
  vi.mocked(startAuthentication).mockRejectedValueOnce(
    new DOMException("Cancelled", "NotAllowedError"),
  );
  const verified: unknown[] = [];
  server.use(
    api.post("/api/auth/sign-in", ({ response }) =>
      response(200).json({ mfaRequired: true, methods: ["webauthn", "totp"] }),
    ),
    api.post("/api/auth/mfa/webauthn/options", () => Response.json({ challenge: "abc" })),
    api.post("/api/auth/mfa/verify", async ({ request }) => {
      verified.push(await request.json());
      return Response.json({ userId: "u1", username: "alice", name: "Alice" });
    }),
  );
  const navigate = login();
  submitLogin();
  await screen.findByRole("heading", { name: t.mfaChallengeTitle });
  expect(screen.queryByRole("button", { name: t.signIn })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: t.mfaPasskeyButton }));
  await screen.findByText(t.mfaPasskeyCancelled);
  expect(navigate).not.toHaveBeenCalled();
  expect(verified).toEqual([]);
  await userEvent.click(screen.getByRole("tab", { name: t.mfaTabTotp }));
  fill(t.mfaTotpCode, "012345");
  fireEvent.click(screen.getByRole("button", { name: t.mfaVerify }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: "/", replace: true }));
  expect(verified).toEqual([{ method: "totp", code: "012345" }]);
});

it("lets the Agent fill a Recovery Code without revealing it in the login challenge", async () => {
  server.use(
    api.post("/api/auth/sign-in", ({ response }) =>
      response(200).json({ mfaRequired: true, methods: ["totp", "recovery_code"] }),
    ),
  );
  login();
  submitLogin();
  await userEvent.click(await screen.findByRole("tab", { name: t.mfaTabRecovery }));
  const input = screen.getByLabelText<HTMLInputElement>(t.mfaRecoveryCode);
  fireEvent.input(input, { target: { value: "ABCD-1234" } });
  expect(agent.snapshot().find((entry) => entry.label === t.mfaRecoveryCode)?.value).toBe(
    "[redacted]",
  );
  await act(async () => {
    const result = await agent.act({
      steps: [{ ref: t.mfaRecoveryCode, action: "setValue", args: ["WXYZ-5678"] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(input.value).toBe("WXYZ-5678");
  expect(JSON.stringify(agent.snapshot())).not.toContain("WXYZ-5678");
});

function reset(url: string) {
  vi.spyOn(Reset, "useLoaderData").mockReturnValue(config);
  vi.spyOn(Reset, "useRouteContext").mockReturnValue({
    publicSettings: { passwordMinLength: 8 },
  } as ReturnType<typeof Reset.useRouteContext>);
  const Page = Reset.options.component!;
  return show(<Page />, url);
}

it("offers a new link when the reset token is absent from the fragment", async () => {
  reset("/reset-password?token=query");
  await screen.findByText(t.invalidResetLink);
  expect(screen.getByRole("link", { name: t.requestNewLink }).getAttribute("href")).toBe(
    "/forgot-password",
  );
  expect(screen.queryByRole("button", { name: t.resetPasswordTitle })).toBeNull();
});

it("rejects mismatched passwords locally, then reports an expired reset token", async () => {
  const requests: unknown[] = [];
  server.use(
    api.post("/api/auth/reset-password", async ({ request }) => {
      requests.push(await request.json());
      return Response.json({ message: "This reset token has expired" }, { status: 400 });
    }),
  );
  const navigate = reset("/reset-password#token=link%2Btoken");
  const submit = await screen.findByRole("button", { name: t.resetPasswordTitle });
  fireEvent.input(screen.getByLabelText(/^New password/u, { selector: "input" }), {
    target: { value: "Secret123!" },
  });
  fill(t.confirmNewPassword, "Different123!");
  fireEvent.click(submit);
  await screen.findByText(en.validation.passwordMismatch);
  expect(requests).toEqual([]);
  fill(t.confirmNewPassword, "Secret123!");
  fireEvent.click(submit);
  await screen.findByText("This reset token has expired");
  expect(requests).toEqual([{ newPassword: "Secret123!", token: "link+token" }]);
  expect(navigate).not.toHaveBeenCalled();
});

function setup(impersonating = false) {
  vi.spyOn(Setup, "useSearch").mockReturnValue({ redirect: "/account" });
  vi.spyOn(Setup, "useRouteContext").mockReturnValue({ impersonating } as ReturnType<
    typeof Setup.useRouteContext
  >);
  const Page = Setup.options.component!;
  return show(<Page />);
}

it("offers to stop Impersonation without loading the target's MFA Factors", async () => {
  server.use(
    api.post("/api/sessions/stop-impersonating", () =>
      Response.json({ message: "Unable to stop" }, { status: 403 }),
    ),
  );
  const navigate = setup(true);
  await userEvent.click(screen.getByRole("button", { name: en.shell.stopImpersonation }));
  await screen.findByText("Unable to stop");
  expect(calls.map((r) => new URL(r.url).pathname)).toEqual(["/api/sessions/stop-impersonating"]);
  expect(navigate).not.toHaveBeenCalled();
});

function passwordAccount() {
  return api.get("/api/me/identities", ({ response }) =>
    response(200).json({ hasPassword: true, recentSso: false, identities: [], providers: [] }),
  );
}

it("allows sign-out when required MFA setup cannot load", async () => {
  server.use(
    passwordAccount(),
    api.get("/api/me/mfa", () => new Response(null, { status: 503 })),
    api.post("/api/auth/sign-out", () => Response.json({ success: true })),
  );
  const navigate = setup();
  await screen.findByRole("heading", { name: t.requiredMfaTitle });
  await screen.findByText(en.account.mfaLoadFailed);
  await userEvent.click(screen.getByRole("button", { name: t.forcedSignOut }));
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({ to: "/login", search: {}, replace: true }),
  );
});

it("clears cancelled step-up credentials and allows retry after MFA recovery code regeneration fails", async () => {
  const bodies: unknown[] = [];
  server.use(
    passwordAccount(),
    api.get("/api/me/mfa", ({ response }) =>
      response(200).json({
        mfaEnabled: true,
        mfaRequired: true,
        policy: "required_all",
        totp: { enabled: true, verifiedAt: "2026-01-01T00:00:00Z" },
        passkeys: [],
        recoveryCodesRemaining: 1,
      }),
    ),
    api.post("/api/me/mfa/recovery-codes/regenerate", async ({ request }) => {
      bodies.push(await request.json());
      return bodies.length === 1
        ? Response.json({ message: "Incorrect current password" }, { status: 400 })
        : Response.json({ recoveryCodes: ["NEW-CODE"] });
    }),
  );
  setup();
  const user = userEvent.setup();
  const regenerate = { name: en.account.mfaRecoveryRegenerate };
  const open = async () => {
    await user.click(await screen.findByRole("button", regenerate));
    const dialog = within(await screen.findByRole("dialog"));
    return {
      dialog,
      password: dialog.getByLabelText<HTMLInputElement>(/Current password/u, { selector: "input" }),
      confirm: dialog.getByRole<HTMLButtonElement>("button", { name: "Generate new codes" }),
    };
  };
  const draft = await open();
  await user.type(draft.password, "discard");
  await user.click(draft.dialog.getByRole("button", { name: en.account.mfaCancelSetup }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const fresh = await open();
  expect(fresh.password.value).toBe("");
  expect(fresh.confirm.disabled).toBe(true);
  await user.type(fresh.password, "wrong");
  await user.click(fresh.confirm);
  await screen.findByText("Incorrect current password");
  await user.clear(fresh.password);
  await user.type(fresh.password, "correct");
  await user.click(fresh.confirm);
  await screen.findByText("NEW-CODE");
  expect(bodies).toEqual([{ currentPassword: "wrong" }, { currentPassword: "correct" }]);
});
