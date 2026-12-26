import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  Building2,
  Check,
  CircleCheck,
  Eye,
  Network,
  UserRound,
  UserRoundCheck,
  UsersRound,
} from "lucide-react";
import { useState } from "react";

import { useSite } from "@/i18n/site";

import { useSelectionTrack } from "./selection-motion";

const units = [
  { id: "hq", x: 50, y: 15, icon: Building2 },
  { id: "east", x: 32, y: 50, icon: Network },
  { id: "south", x: 78, y: 50, icon: Network },
  { id: "shanghai", x: 17, y: 85, icon: UsersRound },
  { id: "hangzhou", x: 47, y: 85, icon: UsersRound },
] as const;

const examples = [
  { code: "ALL", note: "allDetail", units: units.map((u) => u.id) },
  { code: "CUSTOM", note: "customDetail", units: ["south", "shanghai"] },
  { code: "DEPT", note: "deptDetail", units: ["east"] },
  { code: "DEPT_AND_CHILD", note: "childDetail", units: ["east", "shanghai", "hangzhou"] },
  { code: "SELF", note: "selfDetail", units: [] },
] as const;
const regions = "M260 39V83H166V128M260 83H406V128";
const cities = "M166 128V172H88V217M166 172H244V217";

export function DataScope() {
  const { t, base } = useSite();
  const [scope, setScope] = useState<(typeof examples)[number]>(examples[3]);
  const track = useSelectionTrack<HTMLFieldSetElement>(scope.code);
  const selected = new Set<string>(scope.units);
  return (
    <section className="wrapper feature range">
      <div>
        <small className="topic">// 02　 DATA SCOPE</small>
        <h2>{t.scopes}</h2>
        <p>{t.scopeIntro}</p>
        <fieldset ref={track} className="switches selection-fill" aria-label={t.scopes}>
          {examples.map((item) => (
            <button
              key={item.code}
              type="button"
              aria-pressed={scope === item}
              onClick={() => setScope(item)}
            >
              <Check aria-hidden />
              {t[item.code]}
              <code>{item.code}</code>
            </button>
          ))}
        </fieldset>
        <Link to={base + "/docs/platform/rbac-and-data-scope"} className="more">
          {t.scopeLink}
          <ArrowRight aria-hidden />
        </Link>
      </div>
      <div className="example">
        <div className="diagram-top">
          <span>
            <Network aria-hidden />
            <code>scope = {scope.code}</code>
          </span>
          <b>
            <UserRound aria-hidden />
            {t.belongs}
          </b>
        </div>
        <div className="diagram" aria-hidden>
          <svg viewBox="0 0 520 255" fill="none" preserveAspectRatio="none" strokeWidth="1.8">
            <path d={regions} stroke={selected.has("hq") ? "var(--brand)" : "var(--line)"} />
            <path
              d={cities}
              stroke={
                selected.has("east") && selected.has("shanghai") ? "var(--brand)" : "var(--line)"
              }
            />
          </svg>
          {units.map(({ id, x, y, icon: Icon }) => (
            <span
              key={id}
              className={selected.has(id) ? "unit on" : "unit"}
              style={{ left: `${x}%`, top: `${y}%` }}
            >
              <Icon />
              {t[id]}
              <CircleCheck />
            </span>
          ))}
          <div className="only" data-visible={scope.code === "SELF"}>
            <UserRoundCheck />
            <b>{t.own}</b>
          </div>
        </div>
        <p aria-live="polite">
          <Eye aria-hidden />
          <span key={scope.code}>{t[scope.note]}</span>
        </p>
      </div>
    </section>
  );
}
