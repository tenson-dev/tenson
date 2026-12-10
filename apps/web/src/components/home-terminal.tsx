import { Check, Copy, ExternalLink, Play, RotateCcw, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { localAdminUrl, localApiReferenceUrl } from "@/lib/shared";

type TerminalMode = "fullstack" | "web";

interface TerminalLine {
  type: "comment" | "command" | "spacer";
  text: string;
}

interface SimLogLine {
  time: string;
  tag: string;
  text: string;
  ok?: boolean;
}

const TERMINAL_PRESETS: Record<
  TerminalMode,
  {
    label: string;
    hint: string;
    lines: TerminalLine[];
    copyText: string;
    simLogs: SimLogLine[];
  }
> = {
  fullstack: {
    label: "全栈开发",
    hint: "API :3001 + ADMIN :3000",
    lines: [
      { type: "comment", text: "# 01 · 准备环境变量与工作区依赖" },
      { type: "command", text: "cp .env.example .env && pnpm install" },
      { type: "spacer", text: "" },
      { type: "comment", text: "# 02 · 启动 PostgreSQL 17 / Redis 7 / RustFS" },
      {
        type: "command",
        text: "pnpm infra:up && pnpm db:migrate && pnpm db:seed",
      },
      { type: "spacer", text: "" },
      { type: "comment", text: "# 03 · 拉起 API (:3001) 与后台工作台 (:3000)" },
      { type: "command", text: "pnpm dev" },
    ],
    copyText: [
      "cp .env.example .env && pnpm install",
      "pnpm infra:up && pnpm db:migrate && pnpm db:seed",
      "pnpm dev",
    ].join("\n"),
    simLogs: [
      {
        time: "00.11s",
        tag: "INFRA",
        text: "postgres:17-alpine · Session tables + ltree ready (:5432)",
      },
      {
        time: "00.24s",
        tag: "REDIS",
        text: "Authorization Snapshot cache & Pub/Sub online (:6379)",
      },
      {
        time: "00.39s",
        tag: "API  ",
        text: "Hono OpenAPI 3.1 · native Argon2id listening on :3001",
      },
      {
        time: "00.54s",
        tag: "ADMIN",
        text: "TanStack Start SSR + /api proxy ready on :3000",
      },
      {
        time: "00.68s",
        tag: "READY",
        text: "ALL_SYSTEMS_NOMINAL · 5-Level Data Scope armed",
        ok: true,
      },
    ],
  },
  web: {
    label: "仅文档站",
    hint: "STATIC EDGE :3002",
    lines: [
      { type: "comment", text: "# 01 · 安装工作区依赖（零数据库依赖）" },
      { type: "command", text: "pnpm install" },
      { type: "spacer", text: "" },
      { type: "comment", text: "# 02 · 独立启动官网与技术文档站 (:3002)" },
      { type: "command", text: "pnpm dev:web" },
      { type: "spacer", text: "" },
      { type: "comment", text: "# 03 · 静态预渲染产物与 /llms.txt" },
      { type: "command", text: "pnpm --filter web build" },
    ],
    copyText: ["pnpm install", "pnpm dev:web"].join("\n"),
    simLogs: [
      {
        time: "00.09s",
        tag: "MDX  ",
        text: "compiled 18 Chinese docs + multilingual Orama index",
      },
      {
        time: "00.21s",
        tag: "LLMS ",
        text: "generated /llms.txt, /llms-full.txt & 18 *.md files",
      },
      {
        time: "00.34s",
        tag: "EDGE ",
        text: "zero DB/Redis imports verified (ADR-0007 pass)",
      },
      {
        time: "00.46s",
        tag: "READY",
        text: "STATIC_SITE_ONLINE · listening on http://localhost:3002",
        ok: true,
      },
    ],
  },
};

export function HomeTerminal() {
  const [mode, setMode] = useState<TerminalMode>("fullstack");
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
  const [simVisibleCount, setSimVisibleCount] = useState<number | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const simTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  function clearSimTimers() {
    for (const timer of simTimersRef.current) clearTimeout(timer);
    simTimersRef.current = [];
  }

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      clearSimTimers();
    };
  }, []);

  async function copyText(text: string, target: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedTarget(null), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  }

  function handleModeChange(nextMode: TerminalMode) {
    clearSimTimers();
    setSimVisibleCount(null);
    setMode(nextMode);
  }

  function runSimulation() {
    clearSimTimers();
    const total = TERMINAL_PRESETS[mode].simLogs.length;
    setSimVisibleCount(0);
    for (let i = 1; i <= total; i += 1) {
      const timer = setTimeout(() => {
        setSimVisibleCount(i);
      }, i * 320);
      simTimersRef.current.push(timer);
    }
  }

  const preset = TERMINAL_PRESETS[mode];
  const isSimulating = simVisibleCount !== null;
  const isSimDone = simVisibleCount === preset.simLogs.length;

  return (
    <div className="relative overflow-hidden rounded-xl border border-[#84929F]/30 bg-[#19232D] text-[#EFF2F4] shadow-2xl shadow-[#19232D]/25">
      {/* Subtle Animated Top Beam */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px overflow-hidden"
      >
        <div className="animate-beam-x h-full w-1/3 bg-linear-to-r from-transparent via-[#369DAD] to-transparent" />
      </div>

      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#84929F]/20 bg-[#141D26] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="flex items-center gap-1.5" aria-hidden="true">
            <span className="size-2.5 rounded-full bg-[#369DAD]" />
            <span className="size-2.5 rounded-full bg-[#193B59]" />
            <span className="size-2.5 rounded-full bg-[#84929F]/40" />
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tracking-wide text-[#84929F]">
            <Terminal className="size-3.5 text-[#369DAD]" aria-hidden="true" />
            BOOTSTRAP.SH
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isSimulating ? (
            <button
              type="button"
              onClick={() => {
                clearSimTimers();
                setSimVisibleCount(null);
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#369DAD]/40 bg-[#193B59]/70 px-2 py-1 font-mono text-[11px] font-medium text-[#EFF2F4] transition-colors hover:border-[#369DAD]"
            >
              <RotateCcw className="size-3 text-[#369DAD]" aria-hidden="true" />
              CMD
            </button>
          ) : (
            <button
              type="button"
              onClick={runSimulation}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#369DAD]/45 bg-[#369DAD]/15 px-2 py-1 font-mono text-[11px] font-medium text-[#369DAD] transition-colors hover:bg-[#369DAD] hover:text-[#10171E]"
            >
              <Play className="size-3 fill-current" aria-hidden="true" />
              RUN
            </button>
          )}

          <button
            type="button"
            onClick={() => void copyText(preset.copyText, "commands")}
            aria-label="复制启动命令"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-[#84929F]/30 bg-[#193B59]/50 px-2.5 py-1 font-mono text-[11px] font-medium text-[#EFF2F4] transition-colors hover:border-[#369DAD] hover:bg-[#193B59]"
          >
            {copiedTarget === "commands" ? (
              <>
                <Check className="size-3 text-[#369DAD]" aria-hidden="true" />
                <span className="text-[#369DAD]">COPIED</span>
              </>
            ) : (
              <>
                <Copy className="size-3 text-[#84929F]" aria-hidden="true" />
                <span>COPY</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div
        role="tablist"
        aria-label="启动模式切换"
        className="flex items-center justify-between gap-2 border-b border-[#84929F]/15 bg-[#19232D] px-4 py-2"
      >
        <div className="inline-flex rounded-md border border-[#84929F]/20 bg-[#141D26] p-0.5">
          {(["fullstack", "web"] as const).map((key) => {
            const active = mode === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleModeChange(key)}
                className={`cursor-pointer rounded px-2.5 py-1 font-mono text-[11px] font-medium transition-all ${
                  active
                    ? "bg-[#193B59] text-[#EFF2F4] shadow-xs"
                    : "text-[#84929F] hover:text-[#EFF2F4]"
                }`}
              >
                {TERMINAL_PRESETS[key].label}
              </button>
            );
          })}
        </div>
        <span className="font-mono text-[11px] text-[#369DAD]">{preset.hint}</span>
      </div>

      {/* Code / Live Simulation Output Area */}
      <div className="min-h-53 overflow-x-auto bg-[#19232D] p-4 font-mono text-xs leading-relaxed sm:text-[13px]">
        {isSimulating ? (
          <div className="flex flex-col gap-2">
            <div className="text-[#84929F]">
              <span className="mr-2 text-[#369DAD]">$</span>
              {mode === "fullstack" ? "pnpm dev" : "pnpm dev:web"}
            </div>
            {preset.simLogs.slice(0, simVisibleCount ?? 0).map((log) => (
              <div key={log.time} className="flex items-start gap-2.5 text-xs">
                <span className="shrink-0 text-[#84929F] tabular-nums">[{log.time}]</span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                    log.ok ? "bg-[#369DAD]/20 text-[#369DAD]" : "bg-[#193B59]/70 text-[#EFF2F4]"
                  }`}
                >
                  {log.tag}
                </span>
                <span className={log.ok ? "font-medium text-[#369DAD]" : "text-[#EFF2F4]"}>
                  {log.text}
                </span>
              </div>
            ))}
            <div className="mt-1 flex items-center gap-1.5 text-xs text-[#84929F]">
              <span className="text-[#369DAD]">{isSimDone ? "✓" : "▸"}</span>
              <span>{isSimDone ? "ready for incoming requests" : "booting services..."}</span>
              <span
                aria-hidden="true"
                className="animate-cursor-blink inline-block h-3.5 w-2 bg-[#369DAD]"
              />
            </div>
          </div>
        ) : (
          <pre>
            <code>
              {preset.lines.map((line, index) => {
                if (line.type === "spacer") {
                  return (
                    <span key={index} className="block h-3" aria-hidden="true">
                      {"\n"}
                    </span>
                  );
                }
                if (line.type === "comment") {
                  return (
                    <span key={index} className="block text-[#84929F] select-none">
                      {line.text}
                    </span>
                  );
                }
                const isLast = index === preset.lines.length - 1;
                return (
                  <span key={index} className="block text-[#EFF2F4]">
                    <span className="mr-2 text-[#369DAD] select-none" aria-hidden="true">
                      $
                    </span>
                    {line.text}
                    {isLast && (
                      <span
                        aria-hidden="true"
                        className="animate-cursor-blink ml-1.5 inline-block h-3.5 w-2 translate-y-0.5 bg-[#369DAD]"
                      />
                    )}
                  </span>
                );
              })}
            </code>
          </pre>
        )}
      </div>

      {/* Bottom Telemetry & Credentials */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#84929F]/20 bg-[#141D26] px-4 py-2.5 text-xs text-[#84929F]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[11px]">SUPER ADMIN:</span>
          <button
            type="button"
            onClick={() => void copyText("admin", "user")}
            title="点击复制用户名"
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#84929F]/30 bg-[#19232D] px-1.5 py-0.5 font-mono text-[11px] text-[#EFF2F4] transition-colors hover:border-[#369DAD]"
          >
            admin
            {copiedTarget === "user" && (
              <Check className="size-3 text-[#369DAD]" aria-hidden="true" />
            )}
          </button>
          <span aria-hidden="true">/</span>
          <button
            type="button"
            onClick={() => void copyText("Admin123!", "pass")}
            title="点击复制密码"
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#84929F]/30 bg-[#19232D] px-1.5 py-0.5 font-mono text-[11px] text-[#EFF2F4] transition-colors hover:border-[#369DAD]"
          >
            Admin123!
            {copiedTarget === "pass" && (
              <Check className="size-3 text-[#369DAD]" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px]">
          <a
            href={localAdminUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[#EFF2F4] transition-colors hover:text-[#369DAD]"
          >
            Admin :3000
            <ExternalLink className="size-3 text-[#84929F]" aria-hidden="true" />
          </a>
          <span className="text-[#84929F]/40" aria-hidden="true">
            /
          </span>
          <a
            href={localApiReferenceUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[#EFF2F4] transition-colors hover:text-[#369DAD]"
          >
            Scalar /reference
            <ExternalLink className="size-3 text-[#84929F]" aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>
  );
}
