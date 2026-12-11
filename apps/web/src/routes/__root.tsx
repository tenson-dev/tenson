import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { i18nProvider, uiTranslations } from "fumadocs-ui/i18n";
import { RootProvider } from "fumadocs-ui/provider/tanstack";

import SearchDialog from "@/components/search";
import { SiteHeader } from "@/components/site-header";
import { i18n } from "@/i18n/config";
import { useSite } from "@/i18n/site";
import { ui } from "@/i18n/ui";

import appCss from "@/styles/app.css?url";

const translations = i18n.translations().extend(uiTranslations()).add(ui);
const searchConfig = { SearchDialog };

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  component: RootComponent,
});

function RootComponent() {
  const { locale } = useSite();
  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="flex min-h-screen flex-col">
        <RootProvider i18n={i18nProvider(translations, locale)} search={searchConfig}>
          <SiteHeader />
          <Outlet />
        </RootProvider>
        <Scripts />
      </body>
    </html>
  );
}
