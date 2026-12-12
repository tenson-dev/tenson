// @vitest-environment happy-dom
import type { Locale } from "@workspace/shared/i18n";
import { createNewPasswordSchema } from "@workspace/shared/schemas";
import { Button } from "@workspace/ui/components/button";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { formValidation, useAdminForm } from "@/components/admin-form";
import { loadAdminMessages } from "@/i18n/messages";

function Fields({
  readOnly = false,
  min = 8,
  onSave,
}: {
  readOnly?: boolean;
  min?: number;
  onSave?: (password: string) => void;
}) {
  const form = useAdminForm({
    defaultValues: { username: "sample", password: "abc1", department: null as number | null },
    ...formValidation(
      z.object({
        username: z.string().min(1),
        password: createNewPasswordSchema(min),
        department: z.number().nullable(),
      }),
    ),
    onSubmit: ({ value }) => onSave?.(value.password),
  });

  return (
    <form.AppForm>
      <form.Form>
        <form.AppField name="username">
          {(field) => <field.Text id="test-username" label="Username" />}
        </form.AppField>
        <form.AppField name="password">
          {(field) => (
            <field.Password
              id="test-password"
              label="Password"
              description="Password policy"
              disabled={readOnly}
              required
            />
          )}
        </form.AppField>
        <form.AppField name="department">
          {(field) => <field.Department id="test-dept" label="Department" nodes={[]} required />}
        </form.AppField>
      </form.Form>
    </form.AppForm>
  );
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Admin bound form fields", () => {
  it.each<[Locale, string]>([
    ["zh-CN", "新密码至少需要 18 个字符"],
    ["en-US", "The new password must contain at least 18 characters."],
    ["ja-JP", "新しいパスワードは 18 文字以上で入力してください。"],
  ])(
    "links the field to the translated error after actual focus loss in %s",
    async (locale, expected) => {
      const messages = await loadAdminMessages(locale);
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(
            <IntlProvider locale={locale} messages={messages}>
              <Fields min={18} />
            </IntlProvider>,
          ),
        );

        const password = container.querySelector<HTMLInputElement>("#test-password")!;
        expect(password.labels?.[0]?.textContent).toContain("Password");
        expect(password.getAttribute("aria-describedby")).toBe("test-password-description");
        expect(
          container.querySelector('[role="group"][aria-labelledby="test-dept-label"]'),
        ).not.toBeNull();
        expect(password.hasAttribute("aria-invalid")).toBe(false);
        expect(container.querySelector("#test-password-error")).toBeNull();

        await act(async () => {
          password.focus();
          password.blur();
        });
        expect(password.getAttribute("aria-describedby")).toBe(
          "test-password-description test-password-error",
        );
        expect(password.getAttribute("aria-invalid")).toBe("true");
        expect(container.querySelector("#test-password-error")?.textContent).toContain(expected);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    },
  );

  it("validates after the next control receives its click during a pointer blur", async () => {
    const messages = await loadAdminMessages("en-US");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const clicked = vi.fn(() => container.querySelector("#test-password-error"));
    try {
      await act(async () =>
        root.render(
          <IntlProvider locale="en-US" messages={messages}>
            <Fields />
            <Button id="next-control" onClick={clicked}>
              Next
            </Button>
          </IntlProvider>,
        ),
      );

      const password = container.querySelector<HTMLInputElement>("#test-password")!;
      const next = container.querySelector<HTMLButtonElement>("#next-control")!;
      const nativeMatches = next.matches.bind(next);
      let pointerDown = true;
      vi.spyOn(next, "matches").mockImplementation((selector) =>
        selector === ":active" ? pointerDown : nativeMatches(selector),
      );

      await act(async () => {
        password.focus();
        next.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        next.focus();
      });
      expect(container.querySelector("#test-password-error")).toBeNull();

      await act(async () => {
        pointerDown = false;
        next.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
        next.click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });

      expect(clicked).toHaveBeenCalledOnce();
      expect(clicked).toHaveReturnedWith(null);
      expect(password.getAttribute("aria-invalid")).toBe("true");
      expect(container.querySelector("#test-password-error")?.textContent).toContain(
        "The new password must contain at least 8 characters.",
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("submits the corrected value when the active field has not blurred yet", async () => {
    const messages = await loadAdminMessages("en-US");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onSave = vi.fn();
    try {
      await act(async () =>
        root.render(
          <IntlProvider locale="en-US" messages={messages}>
            <Fields onSave={onSave} />
          </IntlProvider>,
        ),
      );

      const form = container.querySelector("form")!;
      const username = container.querySelector<HTMLInputElement>("#test-username")!;
      const password = container.querySelector<HTMLInputElement>("#test-password")!;
      await act(async () => {
        username.focus();
        password.focus();
      });
      expect(password.hasAttribute("aria-invalid")).toBe(false);

      await act(async () => {
        password.value = "Valid123!";
        password.dispatchEvent(new InputEvent("input", { bubbles: true }));
      });
      expect(document.activeElement).toBe(password);

      await act(async () => form.requestSubmit());
      expect(onSave).toHaveBeenCalledExactlyOnceWith("Valid123!");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("keeps a read-only password associated with its label", async () => {
    const messages = await loadAdminMessages("en-US");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <IntlProvider locale="en-US" messages={messages}>
            <Fields readOnly />
          </IntlProvider>,
        ),
      );
      const password = container.querySelector<HTMLInputElement>("#test-password")!;
      expect(password.disabled).toBe(true);
      expect(password.labels?.[0]?.textContent).toContain("Password");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
