import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  Scripts,
  useParams,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { FrameworkProvider, type Framework } from "fumadocs-core/framework";
import { i18nProvider, uiTranslations } from "fumadocs-ui/i18n";
import { RootProvider } from "fumadocs-ui/provider/base";
import { useMemo, type ReactNode } from "react";

import SearchDialog from "@/components/search";
import { SiteHeader } from "@/components/site-header";
import { i18n } from "@/i18n/config";
import { useSite } from "@/i18n/site";
import { ui } from "@/i18n/ui";
import { stripBasePath, withBasePath } from "@/lib/base-path";

import appCss from "@/styles/app.css?url";

const translations = i18n.translations().extend(uiTranslations()).add(ui);
const searchConfig = { SearchDialog };

const fumadocsFramework: Framework = {
  Link({ href = "", prefetch = true, children, ...props }) {
    const router = useRouter();
    if (href.startsWith("#")) {
      return (
        <a href={href} {...props}>
          {children}
        </a>
      );
    }
    const hashIdx = href.indexOf("#");
    const path = hashIdx === -1 ? href : href.slice(0, hashIdx);
    const searchIdx = path.indexOf("?");
    return (
      <Link
        to={searchIdx === -1 ? path : path.slice(0, searchIdx)}
        search={searchIdx === -1 ? undefined : router.options.parseSearch(path.slice(searchIdx))}
        hash={hashIdx === -1 ? undefined : href.slice(hashIdx + 1)}
        preload={prefetch ? "intent" : false}
        {...props}
      >
        {children}
      </Link>
    );
  },
  usePathname() {
    return useRouterState({
      select: (state) =>
        stripBasePath(((state.isLoading && state.resolvedLocation) || state.location).pathname),
    });
  },
  useRouter() {
    const router = useRouter();
    return useMemo(
      () => ({
        push(url: string) {
          void router.navigate({ href: withBasePath(url) });
        },
        refresh() {
          void router.invalidate();
        },
      }),
      [router],
    );
  },
  useParams() {
    return useParams({ strict: false });
  },
};

function BasePathAwareFrameworkProvider({ children }: { children: ReactNode }) {
  return <FrameworkProvider {...fumadocsFramework}>{children}</FrameworkProvider>;
}

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: withBasePath("/favicon.svg") },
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
        <BasePathAwareFrameworkProvider>
          <RootProvider i18n={i18nProvider(translations, locale)} search={searchConfig}>
            <SiteHeader />
            <Outlet />
          </RootProvider>
        </BasePathAwareFrameworkProvider>
        <Scripts />
      </body>
    </html>
  );
}
