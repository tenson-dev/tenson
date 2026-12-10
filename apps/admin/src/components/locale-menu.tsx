import type { Locale } from "@workspace/shared/i18n";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { useTranslations } from "use-intl";

import { ADMIN_LOCALE_OPTIONS } from "../i18n/messages";
import { useAdminPreferences } from "../i18n/preferences-provider";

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
        render={
          <Button aria-label={t("language")} disabled={pending} size="sm" variant="outline" />
        }
      >
        {ADMIN_LOCALE_OPTIONS.find((option) => option.value === locale)?.label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <LocaleMenuOptions />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
