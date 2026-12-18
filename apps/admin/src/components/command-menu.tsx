import {
  ArrowDown02Icon,
  ArrowUp02Icon,
  CornerDownLeftIcon,
  Search01Icon,
  SearchRemoveIcon,
  User02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import { usePreference } from "@ui-sdk/react/preferences";
import { useShortcut, useShortcutHint } from "@ui-sdk/react/shortcuts";
import { PERMISSIONS } from "@workspace/shared";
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
import { Kbd, KbdGroup } from "@workspace/ui/components/kbd";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { ADMIN_LOCALE_OPTIONS, type AdminMessages, loadAdminMessages } from "../i18n/messages";
import { useAdminPreferences } from "../i18n/preferences-provider";
import { $api } from "../lib/api";
import { useAuthz, useHasPermission } from "../lib/authz";
import { useAdminColorScheme } from "../lib/color-scheme";
import { useCommandEntitySearch } from "../lib/command-entity-search";
import {
  type AdminMenuItem,
  type AdminRoutePath,
  buildAdminMenuTree,
  collectMenuSearchTerms,
  flattenAuthorizedMenus,
} from "../lib/menu";
import { captureAdminException } from "../lib/sentry";

function CommandMenuHints() {
  const t = useTranslations("shell");
  return (
    <div className="hidden shrink-0 items-center gap-4 border-t bg-muted/30 px-5 py-2.5 text-xs text-foreground/65 **:data-[slot=kbd]:border **:data-[slot=kbd]:bg-popover **:data-[slot=kbd]:text-foreground sm:flex">
      <div className="flex items-center gap-4 group-not-focus-within/palette:hidden group-has-data-empty/palette:hidden">
        <span className="flex items-center gap-1.5">
          <KbdGroup>
            <Kbd>
              <HugeiconsIcon icon={ArrowUp02Icon} strokeWidth={2} />
            </Kbd>
            <Kbd>
              <HugeiconsIcon icon={ArrowDown02Icon} strokeWidth={2} />
            </Kbd>
          </KbdGroup>
          {t("commandNavigate")}
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>Enter</Kbd>
          {t("commandOpen")}
        </span>
      </div>
      <span className="ml-auto flex items-center gap-1.5">
        <Kbd>Esc</Kbd>
        <span className="group-has-[input:focus:not(:placeholder-shown)]/palette:hidden">
          {t("commandClose")}
        </span>
        <span className="hidden group-has-[input:focus:not(:placeholder-shown)]/palette:inline">
          {t("commandClear")}
        </span>
      </span>
    </div>
  );
}

function QuickActions({
  onDone,
  onSignOut,
  signingOut,
}: {
  onDone: () => void;
  onSignOut: () => Promise<void>;
  signingOut: boolean;
}) {
  const t = useTranslations();
  const colorScheme = useAdminColorScheme();
  const { resolved } = usePreference(colorScheme);
  const { locale, pending, savePreferences } = useAdminPreferences();
  const nextScheme = resolved === "dark" ? "light" : "dark";
  const itemClass = "h-11 cursor-pointer gap-3 data-highlighted:bg-primary/10 sm:h-10";

  return (
    <CommandGroup className="px-2 py-1" heading={t("shell.commandActions")}>
      <CommandItem
        className={itemClass}
        keywords={[t("shell.appearance")]}
        label={t("shell.commandTheme", { theme: t(`shell.${nextScheme}`) })}
        onSelect={() => {
          colorScheme.set(nextScheme);
          onDone();
        }}
        value="action-theme"
      >
        {t("shell.commandTheme", { theme: t(`shell.${nextScheme}`) })}
      </CommandItem>
      {ADMIN_LOCALE_OPTIONS.filter((option) => option.value !== locale).map((option) => {
        const label = t("shell.commandLocale", { language: option.label });
        return (
          <CommandItem
            className={itemClass}
            disabled={pending}
            key={option.value}
            keywords={[t("preferences.language"), option.value]}
            label={label}
            onSelect={() => {
              onDone();
              void savePreferences({ locale: option.value }, true);
            }}
            value={`action-locale-${option.value}`}
          >
            {label}
          </CommandItem>
        );
      })}
      <CommandItem
        className={itemClass}
        disabled={signingOut}
        label={t("shell.signOut")}
        onSelect={() => {
          onDone();
          void onSignOut();
        }}
        value="action-sign-out"
      >
        {t("shell.signOut")}
      </CommandItem>
    </CommandGroup>
  );
}

const Copilot = lazy(() => import("./agent/copilot"));

export function CommandMenu({
  aiEnabled,
  copilotSessionId,
  copilotOpen,
  onCopilotOpenChange,
  menuTree,
  onSignOut,
  signingOut,
}: {
  aiEnabled?: boolean;
  copilotSessionId?: string;
  copilotOpen?: boolean;
  onCopilotOpenChange?: (open: boolean) => void;
  menuTree: readonly AdminMenuItem[];
  onSignOut: () => Promise<void>;
  signingOut: boolean;
}) {
  const t = useTranslations("shell");
  const authz = useAuthz();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchCatalogs, setSearchCatalogs] = useState<AdminMessages[]>([]);
  const shortcutHint = useShortcutHint("mod+k");
  const entities = useCommandEntitySearch(query, open);
  const permitted = useHasPermission(PERMISSIONS.AGENT_CHAT) && !!copilotSessionId;
  const config = $api.useQuery(
    "get",
    "/api/auth-config",
    {},
    { enabled: aiEnabled === undefined && permitted, staleTime: 60_000 },
  );
  const effectiveAiEnabled = aiEnabled ?? config.data?.aiEnabled === true;
  const enabled = permitted && effectiveAiEnabled;
  const storageKey = `copilot.open.${copilotSessionId}`;
  const [internalCopilot, setInternalCopilot] = useState(false);
  const copilot = copilotOpen ?? internalCopilot;
  const setCopilotState = onCopilotOpenChange ?? setInternalCopilot;
  useEffect(() => {
    let restore = false;
    try {
      restore = permitted && sessionStorage.getItem(storageKey) === "1";
    } catch {
      /* Leave Copilot closed when browser storage is unavailable. */
    }
    // oxlint-disable-next-line react/set-state-in-effect -- Restore browser storage only after the closed menu hydrates.
    setCopilotState(restore);
  }, [permitted, setCopilotState, storageKey]);
  function showCopilot(next: boolean) {
    changeOpen(false);
    setCopilotState(next);
    try {
      if (next) sessionStorage.setItem(storageKey, "1");
      else sessionStorage.removeItem(storageKey);
    } catch {
      /* Storage is optional; the transcript lives on the server. */
    }
  }

  const rootGroup = t("quickNavigation");
  const accountLabel = t("account");
  const filteredMenuTree = useMemo(
    () =>
      effectiveAiEnabled
        ? menuTree
        : menuTree.filter((item) => item.pathPrefix !== "/agent" && !item.to?.startsWith("/agent")),
    [effectiveAiEnabled, menuTree],
  );
  const items = useMemo(
    () => [
      ...flattenAuthorizedMenus(filteredMenuTree, authz, rootGroup),
      {
        id: "account",
        to: "/account" as const,
        label: accountLabel,
        group: rootGroup,
        icon: User02Icon,
        keywords: [],
      },
    ],
    [accountLabel, authz, filteredMenuTree, rootGroup],
  );
  const searchTerms = useMemo(
    () =>
      collectMenuSearchTerms([
        ...items,
        ...searchCatalogs.flatMap((messages) => [
          ...flattenAuthorizedMenus(
            buildAdminMenuTree(messages, { includeAiModules: effectiveAiEnabled }),
            authz,
            messages.shell.quickNavigation,
          ),
          {
            id: "account",
            to: "/account" as const,
            label: messages.shell.account,
            group: messages.shell.quickNavigation,
            keywords: [],
          },
        ]),
      ]),
    [authz, effectiveAiEnabled, items, searchCatalogs],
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

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };

  useShortcut("mod+k", (event) => {
    event.preventDefault();
    changeOpen(!open);
  });

  const handleSelect = (to: AdminRoutePath) => {
    changeOpen(false);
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
        className="top-4 w-lg sm:top-[clamp(1rem,50dvh-17rem,20dvh)] sm:max-w-lg"
        description={t("commandDescription")}
        onOpenChange={changeOpen}
        open={open}
        showCloseButton
        title={t("commandTitle")}
      >
        <Command className="group/palette h-auto p-0" onQueryChange={setQuery}>
          <div className="h-16 content-center border-b pr-14 pl-1 *:pt-0 **:data-[slot=input-group]:bg-transparent [&_svg]:size-5 [&_svg]:opacity-100">
            <CommandInput
              className="min-w-0 text-base placeholder:text-muted-foreground"
              placeholder={t("commandPlaceholder")}
            />
          </div>
          {/* 方向键由搜索框处理，列表共用滚动视口且不参与 Tab 顺序。 */}
          <ScrollArea
            className="max-h-[min(24.5rem,100dvh-6rem)] **:data-[slot=scroll-area-scrollbar]:w-2 sm:max-h-[min(25.5rem,100dvh-9rem)]"
            viewportRender={<CommandList className="overscroll-contain py-1" tabIndex={-1} />}
          >
            {enabled && (
              <CommandGroup heading={t("copilot.title")} className="px-2 py-1">
                <CommandItem
                  label={t("copilot.open")}
                  value="action-copilot"
                  keywords={["AI", "Copilot"]}
                  onSelect={() => showCopilot(true)}
                >
                  {t("copilot.open")}
                </CommandItem>
              </CommandGroup>
            )}
            {grouped.map(([groupName, groupItems]) => (
              <CommandGroup className="px-2 py-1" heading={groupName} key={groupName}>
                {groupItems.map((item) => (
                  <CommandItem
                    className="h-11 cursor-pointer gap-3 data-highlighted:bg-primary/10 sm:h-10"
                    key={item.id}
                    keywords={[item.to, ...(searchTerms.get(item.id) ?? [])]}
                    label={item.label}
                    onSelect={() => handleSelect(item.to)}
                    value={item.id}
                  >
                    {item.icon ? (
                      <HugeiconsIcon
                        aria-hidden
                        className="size-4.5 text-muted-foreground"
                        icon={item.icon}
                        strokeWidth={2}
                      />
                    ) : null}
                    <span className="truncate">{item.label}</span>
                    <CommandShortcut
                      aria-hidden
                      className="hidden group-data-highlighted/command-item:flex"
                    >
                      <HugeiconsIcon className="size-4" icon={CornerDownLeftIcon} strokeWidth={2} />
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            <QuickActions
              onDone={() => changeOpen(false)}
              onSignOut={onSignOut}
              signingOut={signingOut}
            />
            {entities.groups
              .filter(({ items }) => items.length > 0)
              .map((group) => (
                <CommandGroup className="px-2 py-1" heading={group.title} key={group.id}>
                  {group.items.map((item) => (
                    <CommandItem
                      className="h-11 cursor-pointer gap-3 data-highlighted:bg-primary/10 sm:h-10"
                      key={item.id}
                      keywords={[query.trim()]}
                      label={item.label}
                      onSelect={() => {
                        changeOpen(false);
                        void router.navigate({ to: group.to, search: { keyword: item.keyword } });
                      }}
                      value={`entity-${group.id}-${item.id}`}
                    >
                      <span className="truncate">{item.label}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
          </ScrollArea>
          <CommandEmpty className="flex flex-col items-center gap-3 py-10 empty:p-0">
            <HugeiconsIcon
              aria-hidden
              className="size-7"
              icon={SearchRemoveIcon}
              strokeWidth={1.5}
            />
            {t(
              entities.pending
                ? "commandSearching"
                : entities.failed
                  ? "commandSearchFailed"
                  : "commandEmpty",
            )}
          </CommandEmpty>
          <CommandMenuHints />
        </Command>
      </CommandDialog>
      {enabled && copilot && (
        <Suspense fallback={null}>
          <Copilot onClose={() => showCopilot(false)} />
        </Suspense>
      )}
    </>
  );
}
