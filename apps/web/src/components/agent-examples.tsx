import { Link } from "@tanstack/react-router";
import { ArrowRight, BookOpenText, Clock3, ScanSearch, ShieldCheck } from "lucide-react";

import { useSite } from "@/i18n/site";

import { useSelectionTrack, useSwitchPanel } from "./selection-motion";

const examples = [
  { key: "knowledge", icon: BookOpenText, guide: "ai-agent/orchestration" },
  { key: "write", icon: ShieldCheck, guide: "ai-agent/automations-and-runs" },
  { key: "schedule", icon: Clock3, guide: "ai-agent/automations-and-runs" },
] as const;

export function AgentExamples() {
  const { base, t } = useSite();
  const [active, setActive, panel] = useSwitchPanel<(typeof examples)[number]>(examples[0]);
  const track = useSelectionTrack<HTMLFieldSetElement>(active.key);
  const example = t.examples[active.key];
  return (
    <section className="agent-examples">
      <div className="wrapper feature">
        <div>
          <small className="topic">// 01　 AI AGENT</small>
          <h2>{t.agentHeading}</h2>
          <p>{t.agentIntro}</p>
          <fieldset ref={track} className="selection-fill" aria-label={t.scenario}>
            {examples.map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={active === item}
                onClick={() => setActive(item)}
              >
                <item.icon aria-hidden />
                {t[item.key]}
                <ArrowRight aria-hidden />
              </button>
            ))}
          </fieldset>
          <div className="run-links">
            <Link to={base + "/docs/ai-agent"} className="more">
              {t.setup}
              <ArrowRight aria-hidden />
            </Link>
            <Link to={base + "/docs/ai-agent/metering-and-sandbox"} className="more">
              {t.quota}
              <ArrowRight aria-hidden />
            </Link>
          </div>
        </div>
        <div ref={panel} className="agent-trace" aria-live="polite" aria-atomic="true">
          <header>
            <span>
              <ScanSearch aria-hidden />
              {t.scenario}
            </span>
            <code>{t[active.key]}</code>
          </header>
          <p>{example.prompt}</p>
          <ol>
            {Object.values(example.steps).map(({ title, text }, i) => (
              <li key={title}>
                <span aria-hidden>0{i + 1}</span>
                <div>
                  <strong>{title}</strong>
                  <p>{text}</p>
                </div>
              </li>
            ))}
          </ol>
          <Link className="more" to={base + "/docs/" + active.guide}>
            {t.details}
            <ArrowRight aria-hidden />
          </Link>
        </div>
      </div>
    </section>
  );
}
