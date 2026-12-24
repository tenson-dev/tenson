import { Link, useLocation } from "@tanstack/react-router";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverClose,
} from "fumadocs-ui/components/ui/popover";
import { useI18n } from "fumadocs-ui/contexts/i18n";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { useTheme } from "fumadocs-ui/provider/base";
import { ArrowUpRight, Check, Languages, Menu, Moon, Search, Sun } from "lucide-react";
import { useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { useSite } from "@/i18n/site";
import { withBasePath } from "@/lib/base-path";
import { appName, apiReferenceUrl, adminUrl, repositoryUrl } from "@/lib/shared";

import { useSelectionTrack } from "./selection-motion";

export function Brand() {
  const { base } = useSite();
  return (
    <Link to={base || "/"} className="identity">
      <img alt="" className="brandmark" src={withBasePath("/favicon.svg")} width={26} height={26} />
      {appName}
    </Link>
  );
}

function LocaleMenu() {
  const { labels, locale } = useSite();
  const { locales, onChange } = useI18n();
  const title = labels["Choose a language(language switcher)"];
  return (
    <Popover>
      <PopoverTrigger className="ico locale-trigger" aria-label={title}>
        <Languages aria-hidden />
      </PopoverTrigger>
      <PopoverContent className="locale-menu" sideOffset={10} align="end" aria-label={title}>
        <p>
          <span aria-hidden>//</span>
          {title}
        </p>
        {locales?.map((item) => (
          <PopoverClose
            key={item.locale}
            lang={item.locale}
            aria-label={item.name}
            aria-current={locale === item.locale ? "true" : undefined}
            onClick={() => {
              if (locale !== item.locale) onChange?.(item.locale);
            }}
          >
            <code aria-hidden>{item.locale}</code>
            <span>{item.name}</span>
            {locale === item.locale && <Check aria-hidden />}
          </PopoverClose>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function subscribeNoop() {
  return () => {};
}

function getClientShortcutLabel(): string {
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent;
  return /(mac|iphone|ipad|ipod)/i.test(platform) ? "⌘ K" : "Ctrl K";
}

function getServerShortcutLabel(): string {
  return "⌘ K";
}

export function ApiLink({ onClick }: { onClick?: () => void }) {
  const { base, t } = useSite();
  return apiReferenceUrl ? (
    <a onClick={onClick} href={apiReferenceUrl} target="_blank" rel="noreferrer">
      {t.api}
      <ArrowUpRight aria-hidden />
    </a>
  ) : (
    <Link onClick={onClick} to={base + "/docs/api-and-conventions"}>
      {t.apiGuide}
    </Link>
  );
}

export function ProjectLink({ onClick, className }: { onClick?: () => void; className?: string }) {
  const { t } = useSite();
  return (
    <a
      onClick={onClick}
      href={adminUrl ?? repositoryUrl}
      target="_blank"
      rel="noreferrer"
      className={className}
    >
      {adminUrl ? t.admin : t.code}
      <ArrowUpRight aria-hidden />
    </a>
  );
}

export function SiteHeader() {
  const { base, t, labels } = useSite();
  const { resolvedTheme, setTheme } = useTheme();
  const { setOpenSearch } = useSearchContext();
  const path = useLocation({ select: (l) => l.pathname });
  const shortcutLabel = useSyncExternalStore(
    subscribeNoop,
    getClientShortcutLabel,
    getServerShortcutLabel,
  );
  const menu = useRef<HTMLElement>(null);
  const track = useSelectionTrack<HTMLElement>(path);
  const closeMenu = () => menu.current?.hidePopover();
  const links = [
    [base || "/", t.home],
    [base + "/docs", t.docs],
    [base + "/docs/ai-agent", t.agents],
    [base + "/docs/architecture", t.architecture],
    [base + "/docs/deployment", t.deployment],
    ...(!apiReferenceUrl ? [[base + "/docs/api-and-conventions", t.apiGuide] as const] : []),
  ] as const;
  const isAgentGuide = path.startsWith(base + "/docs/agent-");
  const nav = links.map(([url, title]) => (
    <Link
      key={url}
      onClick={closeMenu}
      to={url}
      activeOptions={{ exact: true }}
      aria-current={
        path === url ||
        (title === t.agents && isAgentGuide) ||
        (title === t.docs &&
          !isAgentGuide &&
          path.startsWith(url + "/") &&
          !links.some(([u]) => u === path))
          ? "page"
          : undefined
      }
    >
      {title}
    </Link>
  ));
  const api = apiReferenceUrl && <ApiLink onClick={closeMenu} />;
  return (
    <header className="site-header">
      <div className="wrapper bar">
        <Brand />
        <nav ref={track} className="selection-line" aria-label={t.nav}>
          {nav}
          {api}
        </nav>
        <div className="tools">
          <button
            type="button"
            className="find"
            aria-label={labels["Search(search trigger)"]}
            onClick={() => setOpenSearch(true)}
          >
            <Search aria-hidden />
            <span>{labels["Search(search trigger)"]}</span>
            <kbd>{shortcutLabel}</kbd>
          </button>
          <i aria-hidden />
          <LocaleMenu />
          <button
            type="button"
            className="ico theme-toggle"
            aria-label={labels["Toggle Theme(theme switcher)(aria-label)"]}
            onClick={(event) => {
              const nextTheme = resolvedTheme === "dark" ? "light" : "dark";
              if (
                !document.startViewTransition ||
                window.matchMedia("(prefers-reduced-motion: reduce)").matches
              ) {
                setTheme(nextTheme);
                return;
              }

              const { x, y, width, height } = event.currentTarget.getBoundingClientRect();
              const centerX = x + width / 2;
              const centerY = y + height / 2;
              // 扩散半径需要覆盖距离按钮中心最远的视口角落。
              const radius = Math.hypot(
                Math.max(centerX, window.innerWidth - centerX),
                Math.max(centerY, window.innerHeight - centerY),
              );
              const { style } = document.documentElement;
              style.setProperty("--theme-reveal-origin", `${centerX}px ${centerY}px`);
              style.setProperty("--theme-reveal-radius", `${radius}px`);

              document.startViewTransition({
                types: ["theme-reveal"],
                update: () => flushSync(() => setTheme(nextTheme)),
              });
            }}
          >
            <Moon aria-hidden />
            <Sun aria-hidden />
          </button>
          <button
            type="button"
            className="ico hamburger"
            popoverTarget="mobile-nav"
            aria-label={labels["Toggle Menu(home layout header)(aria-label)"]}
          >
            <Menu aria-hidden />
          </button>
        </div>
      </div>
      <nav id="mobile-nav" ref={menu} popover="auto" aria-label={t.nav}>
        {nav}
        {api}
        <ProjectLink onClick={closeMenu} />
      </nav>
    </header>
  );
}
