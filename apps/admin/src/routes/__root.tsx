import { QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { Preferences, usePreference } from "@ui-sdk/react/preferences";
import { Toaster } from "@workspace/ui/components/toast";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { getAdminDocumentTitle } from "../i18n/document-title";
import { loadAdminPreferences } from "../i18n/preferences";
import { AdminPreferencesProvider } from "../i18n/preferences-provider";
import { adminAuth } from "../lib/auth-bootstrap";
import {
  AdminColorSchemeContext,
  createAdminColorScheme,
  readAdminColorScheme,
} from "../lib/color-scheme";
import { createQueryClient } from "../lib/query-client";

import appCss from "@workspace/ui/globals.css?url";

const loadColorScheme = createIsomorphicFn()
  .server(() => readAdminColorScheme(getRequestHeader("cookie")))
  .client(() => readAdminColorScheme());

export const Route = createRootRoute({
  beforeLoad: async () => {
    // Share one authenticated bootstrap between locale resolution and the route guards.
    const [bootstrap, publicSettings] = await Promise.all([
      adminAuth.getBootstrap(),
      adminAuth.getPublicSettings(),
    ]);
    const regional = await loadAdminPreferences(
      bootstrap.status === "ok" ? bootstrap.data : null,
      publicSettings,
    );
    return { bootstrap, publicSettings, regional };
  },
  loader: loadColorScheme,
  headers: ({ match }) => ({
    "content-language": match.context.regional.locale,
    vary: "Accept-Language, Cookie, X-Timezone",
  }),
  head: ({ match }) => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: getAdminDocumentTitle(match.context) },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  notFoundComponent: NotFound,
  shellComponent: RootDocument,
});

function NotFound() {
  const t = useTranslations("preferences");
  return (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-3xl font-semibold">404</h1>
      <p className="text-sm text-muted-foreground">{t("notFound")}</p>
    </main>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
  const initialColorScheme = Route.useLoaderData();
  const { regional } = Route.useRouteContext();
  const [colorScheme] = useState(() => createAdminColorScheme(initialColorScheme));
  const { value } = usePreference(colorScheme);
  const [queryClient] = useState(() => createQueryClient());

  return (
    <QueryClientProvider client={queryClient}>
      <AdminPreferencesProvider initial={regional}>
        {(current) => (
          <html
            data-color-scheme={value}
            data-default-timezone={current.defaultTimezone}
            data-timezone={current.timezone}
            lang={current.locale}
          >
            <head>
              <HeadContent />
            </head>
            <body className="min-h-svh bg-background text-foreground antialiased">
              <AdminColorSchemeContext value={colorScheme}>
                <UiLocaleProvider locale={current.locale}>
                  <Preferences preferences={[colorScheme]}>
                    {children}
                    <Toaster />
                  </Preferences>
                </UiLocaleProvider>
              </AdminColorSchemeContext>
              <Scripts />
            </body>
          </html>
        )}
      </AdminPreferencesProvider>
    </QueryClientProvider>
  );
}
