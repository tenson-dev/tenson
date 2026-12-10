// @vitest-environment happy-dom
import type { Locale } from "@workspace/shared/i18n";
import { newPasswordSchema } from "@workspace/shared/schemas";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { loadAdminMessages } from "../i18n/messages";
import { formValidation, useAdminForm } from "./admin-form";

function Fields({ readOnly = false }: { readOnly?: boolean }) {
  const form = useAdminForm({
    defaultValues: { password: "abc1", department: null as number | null },
    ...formValidation(
      z.object({
        password: newPasswordSchema,
        department: z.number().nullable(),
      }),
    ),
  });

  return (
    <>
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
    </>
  );
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

describe("Admin bound form fields", () => {
  it.each<[Locale, string]>([
    ["zh-CN", "新密码至少需要 8 个字符"],
    ["en-US", "The new password must contain at least 8 characters."],
    ["ja-JP", "新しいパスワードは 8 文字以上で入力してください。"],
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
              <Fields />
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
