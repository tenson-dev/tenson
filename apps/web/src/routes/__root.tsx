import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { RootProvider } from "fumadocs-ui/provider/tanstack";

import SearchDialog from "@/components/search";
import { appDescription, appName, zhCnTranslations } from "@/lib/shared";

import appCss from "@/styles/app.css?url";

const i18nConfig = {
  locale: "zh-CN",
  translations: zhCnTranslations,
};

const searchConfig = {
  SearchDialog,
};

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: `${appName} — 企业级 RBAC 后台管理平台`,
      },
      {
        name: "description",
        content: appDescription,
      },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="flex min-h-screen flex-col">
        <RootProvider i18n={i18nConfig} search={searchConfig}>
          <Outlet />
        </RootProvider>
        <Scripts />
      </body>
    </html>
  );
}
