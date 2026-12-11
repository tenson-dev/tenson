import { BookOpen, LayoutDashboard, Server } from "lucide-react";
import { useState } from "react";

import { useSite } from "@/i18n/site";

const apps = [
  {
    name: "admin",
    title: "adminPage",
    note: "adminInfo",
    icon: LayoutDashboard,
    port: 3000,
    deps: ["api-client", "shared", "ui"],
  },
  {
    name: "api",
    title: "apiServer",
    note: "apiInfo",
    icon: Server,
    port: 3001,
    deps: ["db", "shared"],
  },
  { name: "web", title: "website", note: "webInfo", icon: BookOpen, port: 3002, deps: [] },
] as const;

export function InteractiveTopology() {
  const { t } = useSite();
  const [active, setActive] = useState<(typeof apps)[number]>(apps[0]);
  return (
    <div className="topology not-prose">
      <fieldset aria-label={t.architecture}>
        {apps.map((app) => (
          <button
            key={app.name}
            type="button"
            aria-pressed={active === app}
            onClick={() => setActive(app)}
          >
            <app.icon aria-hidden />
            {t[app.title]}
            <small>apps/{app.name}</small>
          </button>
        ))}
      </fieldset>
      <section aria-live="polite">
        <strong>apps/{active.name}</strong>
        <code>localhost:{active.port}</code>
        <p>{t[active.note]}</p>
        {active.deps.length
          ? active.deps.map((dep) => <code key={dep}>@workspace/{dep}</code>)
          : t.independent}
      </section>
    </div>
  );
}
