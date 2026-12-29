import { Globe02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Locale } from "@tenson/shared/i18n";
import { buttonVariants } from "@tenson/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@tenson/ui/components/dropdown-menu";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

import { ADMIN_LOCALE_OPTIONS } from "../../i18n/messages";
import { useAdminPreferences } from "../../i18n/preferences-provider";

export function LocaleMenuOptions() {
  const { locale, savePreferences } = useAdminPreferences();

  return (
    <DropdownMenuRadioGroup<Locale>
      onValueChange={(next) => {
        if (next !== locale) void savePreferences({ locale: next });
      }}
      value={locale}
    >
      {ADMIN_LOCALE_OPTIONS.map((option) => (
        <DropdownMenuRadioItem key={option.value} value={option.value}>
          {option.label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

export function LocaleMenu() {
  const t = useTranslations("preferences");
  const { locale, pending } = useAdminPreferences();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("language")}
        className={cn(
          buttonVariants({ size: "sm", variant: "ghost" }),
          "h-7 gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground",
        )}
        disabled={pending}
      >
        <HugeiconsIcon aria-hidden className="size-3.5" icon={Globe02Icon} strokeWidth={1.8} />
        <span>{ADMIN_LOCALE_OPTIONS.find((option) => option.value === locale)?.label}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <LocaleMenuOptions />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
