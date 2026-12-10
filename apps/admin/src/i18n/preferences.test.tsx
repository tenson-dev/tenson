import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { DEFAULT_TIMEZONE } from "@workspace/shared/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { useTranslations } from "use-intl";
import { describe, expect, it } from "vitest";

import { createQueryClient } from "../lib/query-client";
import { loadAdminMessages } from "./messages";
import { readPreferenceCookies, resolveAdminPreferences } from "./preferences";
import { AdminPreferencesProvider } from "./preferences-provider";

function Heading() {
  const t = useTranslations("preferences");
  return <h1>{t("loginTitle")}</h1>;
}

describe("Admin document Locale and Time Zone", () => {
  it.each([
    ["zh-CN", "管理后台登录"],
    ["en-US", "Sign in to Admin"],
    ["ja-JP", "管理画面にログイン"],
  ])("renders the %s Cookie Locale during SSR", async (locale, heading) => {
    const preferences = resolveAdminPreferences(
      {
        ...readPreferenceCookies(`admin-locale=${locale}; admin-timezone=America%2FNew_York`),
        browserAcceptLanguage: "fr-FR",
        defaultTimezone: DEFAULT_TIMEZONE,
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
    expect(html).toContain('data-timezone="America/New_York"');
    expect(html).toContain(heading);
  });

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
