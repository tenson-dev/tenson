import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Link,
  Scripts,
  useRouter,
} from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { Preferences, usePreference } from "@ui-sdk/react/preferences";
import { type PublicSettings, publicSettingsDefaults } from "@workspace/shared/settings";
import { buttonVariants } from "@workspace/ui/components/button";
import { Toaster } from "@workspace/ui/components/toast";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";

import { UnsavedChangesProvider } from "../components/unsaved-changes";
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
import { sanitizeRedirectTarget } from "../lib/redirect";
import { connectBrowserSession } from "../lib/session-sync";

import brandingCss from "../branding.css?url";
import appCss from "@workspace/ui/globals.css?url";

const loadColorScheme = createIsomorphicFn()
  .server(() => readAdminColorScheme(getRequestHeader("cookie")))
  .client(() => readAdminColorScheme());

interface RootRouteContext {
  readCurrentPublicSettings: () => PublicSettings | undefined;
}

export const Route = createRootRouteWithContext<RootRouteContext>()({
  beforeLoad: async ({ preload, context }) => {
    // Intent preloads can follow redirects but never commit these settings to the visible page.
    // Fetch on real navigations so that the revalidation after a save reads its committed value.
    const [bootstrap, publicSettings] = await Promise.all([
      adminAuth.getBootstrap(),
      preload
        ? (context.readCurrentPublicSettings() ?? publicSettingsDefaults)
        : adminAuth.getPublicSettings(),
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
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "stylesheet", href: brandingCss },
      {
        rel: "icon",
        href: match.context.publicSettings.faviconUrl || `${import.meta.env.BASE_URL}favicon.png`,
      },
    ],
  }),
  notFoundComponent: NotFound,
  shellComponent: RootDocument,
});

function NotFound() {
  const t = useTranslations();
  return (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-3xl font-semibold">404</h1>
      <p className="text-sm text-muted-foreground">{t("preferences.notFound")}</p>
      <Link className={buttonVariants({ size: "sm" })} to="/">
        {t("shell.backToDashboard")}
      </Link>
    </main>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
  const initialColorScheme = Route.useLoaderData();
  const { bootstrap, publicSettings, regional } = Route.useRouteContext();
  const router = useRouter();
  const [colorScheme] = useState(() => createAdminColorScheme(initialColorScheme));
  const { value } = usePreference(colorScheme);
  const [queryClient] = useState(() => createQueryClient());
  const hasSession = bootstrap.status === "ok" || bootstrap.status === "password-change-required";

  useEffect(() => {
    let redirecting = false;
    return connectBrowserSession(
      () => {
        const location = router.state.location;
        if (!hasSession || redirecting || location.pathname === "/login") return;
        redirecting = true;
        const target = sanitizeRedirectTarget(location.href);
        queryClient.clear();
        void router
          .navigate({
            to: "/login",
            search: target === "/" ? {} : { redirect: target },
            replace: true,
            ignoreBlocker: true,
          })
          .finally(() => {
            redirecting = false;
          });
      },
      () => {
        queryClient.clear();
        void router.invalidate();
      },
    );
  }, [hasSession, queryClient, router]);

  useEffect(() => {
    if (bootstrap.status === "unauthenticated") queryClient.clear();
  }, [bootstrap.status, queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <AdminPreferencesProvider initial={regional}>
        {(current) => (
          <html
            data-brand-primary={publicSettings.primaryColor}
            data-brand-radius={publicSettings.radiusPreset}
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
                    <UnsavedChangesProvider>{children}</UnsavedChangesProvider>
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
