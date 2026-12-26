import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { DEFAULT_TIMEZONE } from "@tenson/shared/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { useTranslations } from "use-intl";
import { describe, expect, it } from "vitest";

import { loadAdminMessages } from "@/i18n/messages";
import { readPreferenceCookies, resolveAdminPreferences } from "@/i18n/preferences";
import { AdminPreferencesProvider } from "@/i18n/preferences-provider";
import { createQueryClient } from "@/lib/api/query-client";

function Heading() {
  const t = useTranslations("auth");
  return <h1>{t("loginTitle")}</h1>;
}

describe("Admin document Locale and Time Zone", () => {
  it.each([
    {
      locale: "zh-CN",
      heading: "管理后台登录",
      cookie: "admin-locale=zh-CN; admin-timezone=America%2FNew_York",
      timezone: "America/New_York",
    },
    {
      locale: "en-US",
      heading: "Sign in to Admin",
      cookie: "admin-locale=en-US; admin-timezone=America%2FNew_York",
      timezone: "America/New_York",
    },
    {
      locale: "ja-JP",
      heading: "管理画面にログイン",
      cookie: "admin-locale=ja-JP; admin-timezone=America%2FNew_York",
      timezone: "America/New_York",
    },
    { locale: "ja-JP", heading: "管理画面にログイン", cookie: null, timezone: "Europe/Paris" },
  ])(
    "renders initial $locale and $timezone during SSR",
    async ({ locale, timezone, heading, cookie }) => {
      const preferences = resolveAdminPreferences(
        {
          ...readPreferenceCookies(cookie),
          browserAcceptLanguage: "fr-FR",
          defaultLocale: "ja-JP",
          defaultTimezone: "Europe/Paris",
        },
        null,
      );
      const messages = await loadAdminMessages(preferences.locale);
      const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
      const html = renderToStaticMarkup(
        <RouterContextProvider router={router}>
          <QueryClientProvider client={createQueryClient()}>
            <AdminPreferencesProvider initial={{ ...preferences, messages }}>
              {({ locale, timezone }) => (
                <html lang={locale} data-timezone={timezone}>
                  <body>
                    <Heading />
                  </body>
                </html>
              )}
            </AdminPreferencesProvider>
          </QueryClientProvider>
        </RouterContextProvider>,
      );
      expect(html).toContain(`lang="${locale}"`);
      expect(html).toContain(`data-timezone="${timezone}"`);
      expect(html).toContain(heading);
    },
  );

  it("uses the account preferences on another device and isolates the operator Cookie", () => {
    const target = { locale: "ja-JP", timezone: "Asia/Tokyo", impersonatedBy: null } as const;
    const sources = { browserAcceptLanguage: "zh-CN", defaultTimezone: DEFAULT_TIMEZONE };
    expect(resolveAdminPreferences(sources, target)).toMatchObject({
      locale: "ja-JP",
      timezone: "Asia/Tokyo",
      timezonePreference: "Asia/Tokyo",
    });
    expect(
      resolveAdminPreferences(
        {
          ...sources,
          ...readPreferenceCookies(
            "admin-locale=en-US; admin-timezone=browser%3AAmerica%2FNew_York",
          ),
        },
        { ...target, impersonatedBy: "operator" },
      ),
    ).toMatchObject({
      locale: "en-US",
      timezone: "America/New_York",
      timezonePreference: null,
    });
  });
});
