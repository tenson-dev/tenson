import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Box, Cuboid } from "lucide-react";
import { useState } from "react";

import { useSite } from "@/i18n/site";

import { useSelectionTrack } from "./selection-motion";

const layers = [
  {
    label: "AI AGENT",
    key: "agentNode",
    page: "ai-agent",
    x: 93,
    y: 102,
    pin: [224, 157],
    line: "M224 157H181L143 119H92",
    hash: undefined,
  },
  {
    label: "RBAC",
    key: "rbac",
    page: "platform/rbac-and-data-scope",
    x: 631,
    y: 173,
    pin: [536, 246],
    line: "M536 246H565L607 204H666",
    hash: {
      "zh-CN": "权限目录与静态路由",
      "en-US": "permissions-and-static-routes",
      "ja-JP": "権限と静的ルート",
    },
  },
  {
    label: "DATA SCOPE",
    key: "scope",
    page: "platform/rbac-and-data-scope",
    x: 91,
    y: 408,
    pin: [193, 362],
    line: "M193 362H159L128 393H55",
    hash: {
      "zh-CN": "五级数据范围",
      "en-US": "five-data-scopes",
      "ja-JP": "5-種類のデータ範囲",
    },
  },
] as const;

const tracks = [
  "M-33 314 86 243 214 303 435 179 557 240 716 145",
  "M55 368 190 287 368 365 489 293 654 361 759 299",
  "M-5 197 178 276 354 172 559 257 729 156",
  "M58 493 167 428 375 514 558 405 726 474",
  "M441 48 533 89 625 35",
  "M16 111 163 173 296 92",
];

function Circuit() {
  return (
    <svg className="paths tracks" viewBox="0 0 720 540" aria-hidden>
      <defs>
        <pattern
          id="iso-grid"
          width="87"
          height="44"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(-4.6 360 270)"
        >
          <path d="M0 0 87 44M87 0 0 44" fill="none" stroke="currentColor" strokeWidth=".72" />
        </pattern>
        <radialGradient id="fade">
          <stop offset=".18" stopColor="white" />
          <stop offset=".6" stopColor="white" stopOpacity=".88" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="fade-mask">
          <rect width="1030" height="760" x="-167" y="-115" fill="url(#fade)" />
        </mask>
      </defs>
      <g mask="url(#fade-mask)">
        <rect x="-167" y="-115" width="1030" height="760" fill="url(#iso-grid)" opacity=".62" />
        <g fill="none" stroke="currentColor" strokeWidth="1.25">
          {tracks.map((d, index) => (
            <g key={d}>
              <path d={d} />
              <path
                className="relay"
                d={d}
                pathLength="600"
                style={{ animationDelay: `-${index * 1.6}s` }}
              />
            </g>
          ))}
        </g>
        <path
          d="M86 243h.1M167 428h.1M375 514h.1M558 405h.1M654 361h.1M533 89h.1M214 303h.1M163 173h.1M190 287h.1M559 257h.1M557 240h.1"
          stroke="var(--brand-teal)"
          strokeLinecap="square"
          strokeWidth="6"
          opacity=".75"
        />
      </g>
      <g stroke="var(--brand-titanium)" opacity=".52">
        {[
          [54, 239],
          [127, 262],
          [231, 66],
          [492, 42],
          [557, 377],
          [699, 277],
          [410, 453],
          [42, 321],
          [140, 477],
          [586, 70],
        ].map(([x, y]) => (
          <path key={x} d={`M${x} ${y}m-4 0h8m-4 -4v8`} />
        ))}
      </g>
      <path
        stroke="var(--brand-teal)"
        strokeDasharray="3 6"
        opacity=".6"
        d="M161 137V426 M560 124V427 M380 31V491 M326 34V419"
      />
    </svg>
  );
}

export function AccessDiagram() {
  const { locale, t, base } = useSite();
  const [wire, setWire] = useState(false);
  const track = useSelectionTrack<HTMLFieldSetElement>(wire);
  return (
    <figure className="engine" data-wire={wire} aria-label={t.model}>
      <Circuit />
      <span className="shadow-plane" />
      <div className="module solid" aria-hidden />
      <div className="module wire" aria-hidden />
      <svg className="paths pins" viewBox="0 0 720 540" fill="none" aria-hidden>
        {layers.map(({ key, line, pin }) => (
          <g key={key}>
            <path d={line} stroke="currentColor" strokeWidth="1.1" />
            <circle
              cx={pin[0]}
              cy={pin[1]}
              r="4"
              fill="var(--brand-teal)"
              stroke="var(--brand-mist)"
              strokeWidth="1.6"
            />
          </g>
        ))}
      </svg>
      {layers.map(({ label, key, page, x, y, hash }, i) => (
        <Link
          key={key}
          to={base + "/docs/" + page}
          hash={hash?.[locale]}
          className={`node idx${i}`}
          style={{ left: `${x / 7.2}%`, top: `${y / 5.4}%` }}
        >
          <small>
            0{i + 1} / {label}
          </small>
          <span>
            {t[key]}
            <ArrowUpRight aria-hidden />
          </span>
        </Link>
      ))}
      <fieldset ref={track} className="mode-switch selection-fill" aria-label={t.mode}>
        <button type="button" aria-pressed={!wire} onClick={() => setWire(false)}>
          <Box aria-hidden />
          {t.solid}
        </button>
        <button type="button" aria-pressed={wire} onClick={() => setWire(true)}>
          <Cuboid aria-hidden />
          {t.wire}
        </button>
      </fieldset>
    </figure>
  );
}
