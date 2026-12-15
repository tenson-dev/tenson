import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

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
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-muted/30 px-4 py-10">
      <div className="absolute end-4 top-4 sm:end-6 sm:top-6">
        <LocaleMenu />
      </div>
      <div className="w-full max-w-md space-y-6">
        <p className="mb-1.5 text-center text-xs font-medium tracking-widest wrap-anywhere text-muted-foreground">
          {publicSettings.siteName}
        </p>
        <Outlet />
      </div>
    </div>
  );
}
