import {
  Building03Icon,
  ComputerIcon,
  Copy01Icon,
  Globe02Icon,
  Logout03Icon,
  Moon02Icon,
  Shield01Icon,
  Sun03Icon,
  User02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import { Avatar, AvatarFallback } from "@tenson/ui/components/avatar";
import { Button } from "@tenson/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@tenson/ui/components/dropdown-menu";
import { Spinner } from "@tenson/ui/components/spinner";
import { toast } from "@tenson/ui/components/toast";
import type { ColorSchemeValue } from "@ui-sdk/core";
import { usePreference } from "@ui-sdk/react/preferences";
import { useTranslations } from "use-intl";

import { ADMIN_LOCALE_OPTIONS } from "../../i18n/messages";
import { useAdminPreferences } from "../../i18n/preferences-provider";
import { useAdminColorScheme } from "../../lib/layout/color-scheme";
import { LocaleMenuOptions } from "./locale-menu";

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

const CJK_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function getUserInitials(name: string, email: string): string {
  const trimmed = name.trim();
  if (trimmed.length > 0) {
    if (CJK_PATTERN.test(trimmed)) {
      return Array.from(trimmed)[0] ?? "?";
    }
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const first = Array.from(parts[0] ?? "")[0] ?? "";
      const second = Array.from(parts[1] ?? "")[0] ?? "";
      return `${first}${second}`.toUpperCase();
    }
    return Array.from(trimmed).slice(0, 2).join("").toUpperCase();
  }
  const emailTrimmed = email.trim();
  if (emailTrimmed.length > 0) {
    return (Array.from(emailTrimmed)[0] ?? "?").toUpperCase();
  }
  return "?";
}

interface UserMenuProps {
  name: string;
  email: string;
  userId: string;
  departmentName: string | null;
  roleLabel: string;
  signingOut: boolean;
  onSignOut: () => Promise<void>;
}

export function UserMenu({
  name,
  email,
  userId,
  departmentName,
  roleLabel,
  signingOut,
  onSignOut,
}: UserMenuProps) {
  const t = useTranslations("shell");
  const preferences = useTranslations("preferences");
  const { locale } = useAdminPreferences();
  const colorScheme = useAdminColorScheme();
  const { value } = usePreference(colorScheme);

  const initials = getUserInitials(name, email);
  const currentLocaleLabel =
    ADMIN_LOCALE_OPTIONS.find((option) => option.value === locale)?.label ?? locale;

  const handleCopyUserId = async () => {
    try {
      await navigator.clipboard.writeText(userId);
      toast.success(t("copiedUserId"));
    } catch {
      toast.error(t("copyUserIdFailed"));
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("userMenu")}
            className="rounded-full p-0 data-open:bg-accent"
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <Avatar className="size-7">
          <AvatarFallback className="bg-primary/10 text-xs font-semibold text-primary">
            {initials}
          </AvatarFallback>
        </Avatar>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-(--available-width) min-w-0">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="p-2.5 font-normal">
            <div className="flex items-center gap-2.5">
              <Avatar className="size-9 shrink-0">
                <AvatarFallback className="bg-primary/10 text-sm font-semibold text-primary">
                  {initials}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-foreground" title={name}>
                  {name}
                </span>
                <span className="block truncate text-xs text-muted-foreground" title={email}>
                  {email}
                </span>
              </div>
            </div>

            <div className="mt-2.5 space-y-1 rounded-md bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
              {departmentName ? (
                <div
                  className="flex items-center gap-2"
                  title={t("department", { name: departmentName })}
                >
                  <HugeiconsIcon
                    aria-hidden
                    className="size-3.5 shrink-0"
                    icon={Building03Icon}
                    strokeWidth={2}
                  />
                  <span className="sr-only">{t("department", { name: departmentName })}</span>
                  <span aria-hidden className="truncate text-foreground/80">
                    {departmentName}
                  </span>
                </div>
              ) : null}
              <div className="flex items-center gap-2" title={t("role", { name: roleLabel })}>
                <HugeiconsIcon
                  aria-hidden
                  className="size-3.5 shrink-0"
                  icon={Shield01Icon}
                  strokeWidth={2}
                />
                <span className="sr-only">{t("role", { name: roleLabel })}</span>
                <span aria-hidden className="truncate text-foreground/80">
                  {roleLabel}
                </span>
              </div>
            </div>
          </DropdownMenuLabel>
        </DropdownMenuGroup>

        <DropdownMenuSeparator />

        <DropdownMenuGroup>
          <DropdownMenuItem render={<Link to="/account" />}>
            <HugeiconsIcon
              aria-hidden
              className="text-muted-foreground"
              icon={User02Icon}
              strokeWidth={2}
            />
            <span className="truncate">{t("account")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handleCopyUserId}>
            <HugeiconsIcon
              aria-hidden
              className="text-muted-foreground"
              icon={Copy01Icon}
              strokeWidth={2}
            />
            <span className="flex-1 truncate">{t("copyUserId")}</span>
            <span className="max-w-20 shrink-0 truncate font-mono text-xs font-normal text-muted-foreground">
              {userId}
            </span>
          </DropdownMenuItem>
        </DropdownMenuGroup>

        <DropdownMenuSeparator />

        <DropdownMenuGroup>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2.5">
              <HugeiconsIcon
                aria-hidden
                className="text-muted-foreground"
                icon={COLOR_SCHEME_ICONS[value]}
                strokeWidth={2}
              />
              <span className="flex-1 truncate">{t("appearance")}</span>
              <span className="-mr-1 shrink-0 text-xs font-normal text-muted-foreground">
                {t(value)}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup<ColorSchemeValue>
                onValueChange={(next) => colorScheme.set(next)}
                value={value}
              >
                {COLOR_SCHEME_OPTIONS.map((option) => (
                  <DropdownMenuRadioItem key={option} value={option}>
                    <HugeiconsIcon
                      aria-hidden
                      className="text-muted-foreground"
                      icon={COLOR_SCHEME_ICONS[option]}
                      strokeWidth={2}
                    />
                    {t(option)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2.5">
              <HugeiconsIcon
                aria-hidden
                className="text-muted-foreground"
                icon={Globe02Icon}
                strokeWidth={2}
              />
              <span className="flex-1 truncate">{preferences("language")}</span>
              <span className="-mr-1 shrink-0 text-xs font-normal text-muted-foreground">
                {currentLocaleLabel}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <LocaleMenuOptions />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>

        <DropdownMenuSeparator />

        <DropdownMenuGroup>
          {/* 保留菜单以显示退出进度，失败后可以直接重试。 */}
          <DropdownMenuItem
            closeOnSelect={false}
            data-agent-confirm={t("signOutConsequence")}
            disabled={signingOut}
            onSelect={onSignOut}
            variant="destructive"
          >
            {signingOut ? (
              <Spinner aria-hidden className="size-4" />
            ) : (
              <HugeiconsIcon aria-hidden icon={Logout03Icon} strokeWidth={2} />
            )}
            <span className="truncate">{signingOut ? t("signingOut") : t("signOut")}</span>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
