import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import { useShortcut, useShortcutHint } from "@ui-sdk/react/shortcuts";
import { SUPPORTED_LOCALES } from "@workspace/shared/i18n";
import { Button } from "@workspace/ui/components/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@workspace/ui/components/command";
import { Kbd } from "@workspace/ui/components/kbd";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { type AdminMessages, loadAdminMessages } from "../i18n/messages";
import { useAuthz } from "../lib/authz";
import {
  type AdminMenuItem,
  type AdminRoutePath,
  buildAdminMenuTree,
  collectMenuSearchTerms,
  flattenAuthorizedMenus,
} from "../lib/menu";
import { captureAdminException } from "../lib/sentry";

export function CommandMenu({ menuTree }: { menuTree: readonly AdminMenuItem[] }) {
  const t = useTranslations("shell");
  const authz = useAuthz();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [searchCatalogs, setSearchCatalogs] = useState<AdminMessages[]>([]);
  const shortcutHint = useShortcutHint("mod+k");

  const rootGroup = t("quickNavigation");
  const items = useMemo(
    () => flattenAuthorizedMenus(menuTree, authz, rootGroup),
    [authz, menuTree, rootGroup],
  );
  const searchTerms = useMemo(
    () =>
      collectMenuSearchTerms([
        ...items,
        ...searchCatalogs.flatMap((messages) =>
          flattenAuthorizedMenus(
            buildAdminMenuTree(messages),
            authz,
            messages.shell.quickNavigation,
          ),
        ),
      ]),
    [authz, items, searchCatalogs],
  );

  useEffect(() => {
    // The search spans all Locales, so load other catalogs only when the palette is opened.
    if (!open || searchCatalogs.length > 0) return;
    let active = true;
    void Promise.all(SUPPORTED_LOCALES.map(loadAdminMessages))
      .then((catalogs) => {
        if (active) setSearchCatalogs(catalogs);
      })
      .catch((error: unknown) => captureAdminException(error, { scope: "command-menu:i18n" }));
    return () => {
      active = false;
    };
  }, [open, searchCatalogs.length]);

  const grouped = useMemo(
    () => Array.from(Map.groupBy(items, (item) => item.group).entries()),
    [items],
  );

  useShortcut("mod+k", (event) => {
    event.preventDefault();
    setOpen((prev) => !prev);
  });

  const handleSelect = (to: AdminRoutePath) => {
    setOpen(false);
    void router.navigate({ to });
  };

  return (
    <>
      <Button
        aria-keyshortcuts={shortcutHint.ariaKeyshortcuts}
        aria-label={t("commandButton")}
        className="size-8 shrink-0 justify-center gap-2 bg-muted/40 px-0 text-xs text-muted-foreground hover:bg-muted/70 md:h-8 md:w-52 md:justify-between md:px-2.5 lg:w-60"
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
        variant="outline"
      >
        <span className="flex min-w-0 items-center gap-2">
          <HugeiconsIcon
            aria-hidden
            className="size-4 shrink-0 md:size-3.5"
            icon={Search01Icon}
            strokeWidth={2}
          />
          <span className="hidden truncate md:inline">{t("commandButtonHint")}</span>
        </span>
        <Kbd className="hidden shrink-0 border bg-background px-1.5 text-[10px] md:inline-flex">
          {shortcutHint.text}
        </Kbd>
      </Button>

      <CommandDialog
        description={t("commandDescription")}
        onOpenChange={setOpen}
        open={open}
        title={t("commandTitle")}
      >
        <Command>
          <CommandInput placeholder={t("commandPlaceholder")} />
          <CommandList>
            {grouped.map(([groupName, groupItems]) => (
              <CommandGroup heading={groupName} key={groupItems[0]?.id}>
                {groupItems.map((item) => (
                  <CommandItem
                    key={item.id}
                    keywords={[item.to, ...(searchTerms.get(item.id) ?? [])]}
                    label={item.label}
                    onSelect={() => handleSelect(item.to)}
                    value={item.id}
                  >
                    {item.icon ? (
                      <HugeiconsIcon
                        aria-hidden
                        className="size-4 text-muted-foreground"
                        icon={item.icon}
                        strokeWidth={2}
                      />
                    ) : null}
                    <span>{item.label}</span>
                    <CommandShortcut className="font-mono tracking-normal">
                      {item.to}
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
          <CommandEmpty>{t("commandEmpty")}</CommandEmpty>
        </Command>
      </CommandDialog>
    </>
  );
}
