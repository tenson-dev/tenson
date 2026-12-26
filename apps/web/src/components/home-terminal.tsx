import { Link } from "@tanstack/react-router";
import { ArrowRight, Check, Copy, Terminal, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useSite } from "@/i18n/site";

import { useSelectionTrack, useSwitchPanel } from "./selection-motion";

const commands = {
  adminApi: [
    "cp .env.example .env",
    "pnpm install",
    "pnpm infra:up",
    "pnpm db:migrate",
    "pnpm db:seed",
    "pnpm dev",
  ],
  docsOnly: ["pnpm install", "pnpm dev:web"],
};

export function CopyCommand({ text, children }: { text: string; children?: ReactNode }) {
  const { t } = useSite();
  const [state, setState] = useState<"copyCommand" | "copied" | "copyFailed">("copyCommand");
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("copyFailed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("copyCommand"), 2200);
  }
  const Icon = state === "copied" ? Check : state === "copyFailed" ? TriangleAlert : Copy;
  return (
    <button
      type="button"
      onClick={() => void copy()}
      className={children ? "cli-command" : "ico"}
      title={t[state]}
      aria-label={t[state]}
    >
      {children}
      <i>
        <Icon aria-hidden />
      </i>
      <span className={state === "copyFailed" ? "copy-error" : "sr-only"} aria-live="polite">
        {state === "copyCommand" ? "" : t[state]}
      </span>
    </button>
  );
}

export function HomeTerminal() {
  const { t, base } = useSite();
  const [mode, setMode, panel] = useSwitchPanel<keyof typeof commands>("adminApi");
  const track = useSelectionTrack<HTMLDivElement>(mode);
  return (
    <section className="run" id="local">
      <div className="wrapper feature">
        <div>
          <small className="topic">// 03　 QUICK START</small>
          <h2>{t.local}</h2>
          <p>{t.localIntro}</p>
          <div className="run-links">
            <Link to={base + "/docs/deployment"} className="more">
              {t.deployment}
              <ArrowRight aria-hidden />
            </Link>
            <Link to={base + "/docs/getting-started"} className="more">
              {t.fullSteps}
              <ArrowRight aria-hidden />
            </Link>
            <Link to={base + "/docs/guides/scaffolding"} className="more">
              {t.moduleGuide}
              <ArrowRight aria-hidden />
            </Link>
          </div>
        </div>
        <div id="console">
          <div className="console-head">
            <Terminal aria-hidden />
            <div className="selection-line" ref={track}>
              {(["adminApi", "docsOnly"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setMode(tab)}
                  aria-pressed={tab === mode}
                >
                  {t[tab]}
                </button>
              ))}
            </div>
            <CopyCommand key={mode} text={commands[mode].join("\n")} />
          </div>
          <div ref={panel} className="shell-lines">
            {commands[mode].map((cmd) => (
              <code key={cmd}>
                <span aria-hidden>$</span> {cmd}
              </code>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
