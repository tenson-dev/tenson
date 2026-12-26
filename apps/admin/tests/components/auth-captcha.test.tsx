import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { expect, it } from "vitest";

import { AuthCaptcha, captchaRequired } from "@/components/auth/auth-captcha";
import en from "@/i18n/messages/en-US";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/layout/color-scheme";

it("renders Turnstile only when the runtime configuration enables it", () => {
  const render = (provider: "none" | "cloudflare-turnstile") => {
    const captcha = { provider, siteKey: "example-public-key" };
    return {
      required: captchaRequired(captcha),
      html: renderToStaticMarkup(
        <IntlProvider locale="en-US" messages={en} timeZone="UTC">
          <AdminColorSchemeContext value={createAdminColorScheme("light")}>
            <AuthCaptcha captcha={captcha} onTokenChange={() => {}} resetNonce={0} />
          </AdminColorSchemeContext>
        </IntlProvider>,
      ),
    };
  };
  expect(render("none")).toEqual({ required: false, html: "" });
  const enabled = render("cloudflare-turnstile");
  expect(enabled.required).toBe(true);
  expect(enabled.html).toContain(en.auth.captcha);
});
