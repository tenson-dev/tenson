import { Atom, Database, Flame, Layers, X } from "lucide-react";
import { useRef, useState } from "react";

import { useSite } from "@/i18n/site";

function Tailwind() {
  return (
    <svg viewBox="0 0 32 32" fill="currentColor" aria-hidden>
      <path d="M8 13q1.5-6 8.6-6c5.7 0 6.4 4.4 9.7 4.4q3.2 0 5.2-2.7-1.5 6.6-8.5 6.6c-5.8 0-6.7-4.6-10-4.6Q10 10.7 8 13m-7.5 10q1.5-6.6 8.5-6.6c5.7 0 6.4 4.5 9.7 4.5q3.2 0 5.2-2.7-1.5 6.5-8.5 6.5c-5.8 0-6.7-4.6-10-4.6Q2.5 20.3.5 23" />
    </svg>
  );
}
function TypeScript() {
  return (
    <svg viewBox="0 0 32 32" fill="currentColor" aria-hidden>
      <rect x="2" y="2" width="28" height="28" rx="4" />
      <text x="7" y="26" fontSize="16" letterSpacing="-.8" fontWeight="740" fill="var(--paper)">
        TS
      </text>
    </svg>
  );
}
const technologies = [
  ["tanstack", "TanStack", Layers],
  ["react", "React", Atom],
  ["typescript", "TypeScript", TypeScript],
  ["hono", "Hono", Flame],
  ["tailwind", "Tailwind CSS", Tailwind],
  ["postgres", "PostgreSQL", Database],
] as const;
export function TechStackShowcase() {
  const { t } = useSite();
  const dialog = useRef<HTMLDialogElement>(null);
  const [active, setActive] = useState<(typeof technologies)[number]>(technologies[0]);
  return (
    <section className="tech" aria-label={t.stack}>
      <div className="wrapper">
        {technologies.map((item) => {
          const [key, name, Icon] = item;
          return (
            <button
              key={key}
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                setActive(item);
                dialog.current?.showModal();
              }}
            >
              <Icon aria-hidden />
              {name}
            </button>
          );
        })}
      </div>
      <dialog ref={dialog} aria-labelledby="stack-title" className="stack-details">
        <button
          type="button"
          className="ico"
          aria-label={t.close}
          onClick={() => dialog.current?.close()}
        >
          <X aria-hidden />
        </button>
        <small className="topic">// {t.stack}</small>
        <h2 id="stack-title">{active[1]}</h2>
        <p>{t[active[0]]}</p>
      </dialog>
    </section>
  );
}
