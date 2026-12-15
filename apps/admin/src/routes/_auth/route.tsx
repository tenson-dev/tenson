import { createFileRoute, Outlet, redirect, useLocation } from "@tanstack/react-router";

import { BrandMark } from "../../components/brand-mark";
import { LocaleMenu } from "../../components/locale-menu";

export const Route = createFileRoute("/_auth")({
  beforeLoad: ({ context, location }) => {
    if (
      context.bootstrap.status === "password-change-required" &&
      location.pathname !== "/change-password"
    ) {
      const target = new URLSearchParams(location.searchStr).get("redirect");
      throw redirect({
        to: "/change-password",
        search: typeof target === "string" ? { redirect: target } : {},
      });
    }
  },
  component: AuthLayout,
});

function AuthLayout() {
  const { publicSettings } = Route.useRouteContext();
  const onLoginPage = useLocation({ select: (location) => location.pathname === "/login" });
  return (
    <div className="relative isolate flex min-h-svh flex-col items-center justify-center bg-muted/30 px-4 py-10">
      {onLoginPage && publicSettings.loginBackgroundUrl ? (
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          <img alt="" className="size-full object-cover" src={publicSettings.loginBackgroundUrl} />
          <div className="absolute inset-0 bg-background/85" />
        </div>
      ) : null}
      <div className="absolute end-4 top-4 sm:end-6 sm:top-6">
        <LocaleMenu />
      </div>
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center gap-2">
          {publicSettings.logoUrl ? <BrandMark {...publicSettings} /> : null}
          <p className="mb-1.5 text-center text-xs font-medium tracking-widest wrap-anywhere text-muted-foreground">
            {publicSettings.siteName}
          </p>
        </div>
        <Outlet />
        {publicSettings.footerCopyright ? (
          <footer className="text-center text-xs text-muted-foreground">
            {publicSettings.footerCopyright}
          </footer>
        ) : null}
      </div>
    </div>
  );
}
