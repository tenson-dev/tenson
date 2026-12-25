import { Link, useLocation } from "@tanstack/react-router";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { useTheme } from "fumadocs-ui/provider/base";
import { ArrowUpRight, Check, Languages, Menu, Moon, Search, Sun } from "lucide-react";
import { useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { i18n, prefix } from "@/i18n/config";
import { useSite } from "@/i18n/site";
import { ui } from "@/i18n/ui";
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

function LocaleMenu({ path }: { path: string }) {
  const { base, labels, locale } = useSite();
  const rawRoute = path.slice(base.length).replace(/\/$/u, "");
  const isNotFound = rawRoute === "/404";
  const route = isNotFound ? "" : rawRoute;
  const title = labels["Choose a language(language switcher)"];
  const menu = useRef<HTMLElement>(null);
  // 原生弹层关闭时仍保留链接，让预渲染 HTML 与交互时使用同一组导航。
  return (
    <>
      <button
        type="button"
        className="ico locale-trigger"
        popoverTarget="locale-menu"
        aria-label={title}
      >
        <Languages aria-hidden />
      </button>
      <section
        id="locale-menu"
        className="locale-menu"
        ref={menu}
        popover="auto"
        aria-label={title}
      >
        <p>
          <span aria-hidden>//</span>
          {title}
        </p>
        {i18n.languages.map((target, index) => {
          const isCurrent = !isNotFound && locale === target;
          return (
            <Link
              key={target}
              to={prefix(target) + route || "/"}
              hrefLang={target}
              lang={target}
              aria-label={ui[target].displayName}
              aria-current={isCurrent ? "true" : undefined}
              autoFocus={index === 0}
              onBlur={({ relatedTarget }) => {
                // 点击触发按钮时，浏览器会在焦点转移后切换弹层，提前关闭会让它重新打开。
                if (!relatedTarget || relatedTarget.matches(".locale-trigger:active")) return;
                if (!menu.current?.contains(relatedTarget)) menu.current?.hidePopover();
              }}
              onClick={(event) => {
                if (
                  isCurrent &&
                  !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
                ) {
                  event.preventDefault();
                }
                menu.current?.hidePopover();
              }}
              onKeyDown={(event) => {
                if (event.key === " ") {
                  event.preventDefault();
                  event.currentTarget.click();
                }
              }}
            >
              <code aria-hidden>{target}</code>
              <span>{ui[target].displayName}</span>
              {isCurrent && <Check aria-hidden />}
            </Link>
          );
        })}
      </section>
    </>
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
          <LocaleMenu path={path} />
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
