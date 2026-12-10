import type { Locale } from "@workspace/shared/i18n";
import { newPasswordSchema } from "@workspace/shared/schemas";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import { loadAdminMessages } from "../i18n/messages";
import { FormFieldError } from "./form-field-error";

describe("localized form validation", () => {
  it.each<[Locale, string]>([
    ["zh-CN", "新密码至少需要 8 个字符"],
    ["en-US", "The new password must contain at least 8 characters."],
    ["ja-JP", "新しいパスワードは 8 文字以上で入力してください。"],
  ])("renders static schema messages with %s", async (locale, expected) => {
    const input = "abc1";
    const invalid = newPasswordSchema.safeParse(input);
    const html = renderToStaticMarkup(
      <IntlProvider locale={locale} messages={await loadAdminMessages(locale)}>
        <FormFieldError errors={invalid.error?.issues ?? []} value={input} />
      </IntlProvider>,
    );
    expect(html).toContain(expected);
    expect(html).not.toContain("validation.passwordMin");
  });
});
