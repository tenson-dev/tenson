import { QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { Preferences, usePreference } from "@ui-sdk/react/preferences";
import { Toaster } from "@workspace/ui/components/toast";
import { useEffect, useState } from "react";

import {
  AdminColorSchemeContext,
  createAdminColorScheme,
  readAdminColorScheme,
} from "../lib/color-scheme";
import { createQueryClient } from "../lib/query-client";
import { initAdminSentry } from "../lib/sentry";

import appCss from "@workspace/ui/globals.css?url";

const loadColorScheme = createIsomorphicFn()
  .server(() => readAdminColorScheme(getRequestHeader("cookie")))
  .client(() => readAdminColorScheme());

export const Route = createRootRoute({
  loader: loadColorScheme,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "TanStack Admin 管理后台" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  notFoundComponent: () => (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-3xl font-semibold">404</h1>
      <p className="text-sm text-muted-foreground">您访问的后台页面不存在。</p>
    </main>
  ),
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: React.ReactNode }) {
  const initialColorScheme = Route.useLoaderData();
  const [colorScheme] = useState(() => createAdminColorScheme(initialColorScheme));
  const { value } = usePreference(colorScheme);
  const [queryClient] = useState(() => createQueryClient());

  useEffect(() => {
    initAdminSentry();
  }, []);

  return (
    <html data-color-scheme={value} lang="zh-CN">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-svh bg-background text-foreground antialiased">
        <AdminColorSchemeContext value={colorScheme}>
          <Preferences preferences={[colorScheme]}>
            <QueryClientProvider client={queryClient}>
              {children}
              <Toaster />
            </QueryClientProvider>
          </Preferences>
        </AdminColorSchemeContext>
        <Scripts />
      </body>
    </html>
  );
}
