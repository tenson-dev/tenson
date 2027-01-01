import { ComputerIcon, Moon02Icon, Sun03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute, Outlet, redirect, useChildMatches } from "@tanstack/react-router";
import { buttonVariants } from "@tenson/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@tenson/ui/components/dropdown-menu";
import { cn } from "@tenson/ui/lib/utils";
import type { ColorScheme, ColorSchemeValue } from "@ui-sdk/core";
import { usePreference } from "@ui-sdk/react/preferences";
import { useContext } from "react";
import { useTranslations } from "use-intl";

import { AuthBrand } from "../../components/layout/brand-mark";
import { LocaleMenu } from "../../components/layout/locale-menu";
import { AdminColorSchemeContext } from "../../lib/layout/color-scheme";

const COLOR_SCHEME_OPTIONS = [
  "light",
  "dark",
  "system",
] as const satisfies readonly ColorSchemeValue[];

const COLOR_SCHEME_ICONS = {
  light: Sun03Icon,
  dark: Moon02Icon,
  system: ComputerIcon,
} as const satisfies Record<ColorSchemeValue, typeof Sun03Icon>;

const FRAMED_AUTH_ROUTE_IDS = new Set([
  "/_auth/login",
  "/_auth/forgot-password",
  "/_auth/reset-password",
]);

function AuthThemeMenuControl({ colorScheme }: { colorScheme: ColorScheme }) {
  const t = useTranslations("shell");
  const { value } = usePreference(colorScheme);
  const Icon = COLOR_SCHEME_ICONS[value];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("appearance")}
        className={cn(
          buttonVariants({ size: "icon-sm", variant: "ghost" }),
          "size-7 text-muted-foreground hover:text-foreground",
        )}
      >
        <HugeiconsIcon aria-hidden className="size-3.5" icon={Icon} strokeWidth={1.8} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup<ColorSchemeValue>
          onValueChange={(next) => {
            if (next) colorScheme.set(next);
          }}
          value={value}
        >
          {COLOR_SCHEME_OPTIONS.map((option) => (
            <DropdownMenuRadioItem closeOnSelect key={option} value={option}>
              <HugeiconsIcon aria-hidden icon={COLOR_SCHEME_ICONS[option]} strokeWidth={1.8} />
              {t(option)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AuthThemeMenu() {
  const colorScheme = useContext(AdminColorSchemeContext);
  return colorScheme ? <AuthThemeMenuControl colorScheme={colorScheme} /> : null;
}

export const Route = createFileRoute("/_auth")({
  beforeLoad: ({ context, location }) => {
    if (
      context.bootstrap.status === "password-change-required" &&
      location.pathname !== "/change-password"
    ) {
      const target = new URLSearchParams(location.searchStr).get("redirect");
      redirect({
        throw: true,
        to: "/change-password",
        search: typeof target === "string" ? { redirect: target } : {},
      });
    }
  },
  component: AuthLayout,
});

function AuthLayout() {
  const { publicSettings } = Route.useRouteContext();
  // Read the currently rendered child match rather than pending location.pathname so navigating
  // away from /_auth does not briefly swap the card shell before the layout unmounts.
  const childRouteId = useChildMatches({
    select: (matches) => matches[0]?.routeId as string | undefined,
  });
  const onLoginPage = childRouteId === "/_auth/login";
  const isFramedCard = childRouteId !== undefined && FRAMED_AUTH_ROUTE_IDS.has(childRouteId);

  return (
    <div className="relative isolate flex min-h-svh flex-col bg-muted/35 dark:bg-background">
      {onLoginPage && publicSettings.loginBackgroundUrl ? (
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          <img alt="" className="size-full object-cover" src={publicSettings.loginBackgroundUrl} />
          <div className="absolute inset-0 bg-background/85 backdrop-blur-[2px]" />
        </div>
      ) : (
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
          <div className="absolute inset-0 bg-[linear-gradient(to_right,color-mix(in_oklch,var(--foreground)_4%,transparent)_1px,transparent_1px),linear-gradient(to_bottom,color-mix(in_oklch,var(--foreground)_4%,transparent)_1px,transparent_1px)] [mask-image:radial-gradient(ellipse_62%_58%_at_50%_46%,#000_25%,transparent_100%)] bg-[size:40px_40px]" />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_55%_45%_at_50%_0%,color-mix(in_oklch,var(--foreground)_4%,transparent),transparent_70%)]" />
        </div>
      )}

      <header className="flex items-center justify-end px-4 pt-4 sm:px-6 sm:pt-5">
        <div className="inline-flex items-center gap-0.5 rounded-lg border border-border/80 bg-background/85 p-0.5 shadow-2xs backdrop-blur-sm">
          <AuthThemeMenu />
          <span aria-hidden className="h-3.5 w-px bg-border/80" />
          <LocaleMenu />
        </div>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 py-8 sm:py-12">
        {isFramedCard ? (
          <div className="w-full max-w-[420px] space-y-5">
            <div className="overflow-hidden rounded-xl border border-border/85 bg-card shadow-[0_1px_2px_rgb(0_0_0/0.03),0_12px_32px_-12px_rgb(0_0_0/0.08)] dark:shadow-[0_1px_2px_rgb(0_0_0/0.35),0_18px_40px_-14px_rgb(0_0_0/0.6)]">
              <div className="px-7 pt-7 sm:px-8 sm:pt-8">
                <AuthBrand align="start" {...publicSettings} />
              </div>
              <Outlet />
            </div>
            {publicSettings.footerCopyright ? (
              <footer className="text-center text-xs text-muted-foreground">
                {publicSettings.footerCopyright}
              </footer>
            ) : null}
          </div>
        ) : (
          <div className="w-full max-w-lg space-y-6">
            <AuthBrand align="center" {...publicSettings} />
            <Outlet />
            {publicSettings.footerCopyright ? (
              <footer className="text-center text-xs text-muted-foreground">
                {publicSettings.footerCopyright}
              </footer>
            ) : null}
          </div>
        )}
      </main>
    </div>
  );
}
