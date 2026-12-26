import { Link } from "@tanstack/react-router";
import type { Root } from "fumadocs-core/page-tree";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { ArrowRight, Search } from "lucide-react";

import { useSite } from "@/i18n/site";
import { docGroups } from "@/lib/doc-groups";

import { useSelectionTrack, useSwitchPanel } from "./selection-motion";

export function DocsDirectory({ tree }: { tree: Root }) {
  const { t } = useSite();
  const { setOpenSearch } = useSearchContext();
  const [selected, setSelected, panel] = useSwitchPanel(0);
  const track = useSelectionTrack<HTMLFieldSetElement>(selected);
  const groups = docGroups(tree);
  return (
    <section className="wrapper library">
      <small className="topic">// 04　 DOCS</small>
      <div className="lib-head">
        <h2>{t.docNav}</h2>
        <button type="button" className="more" onClick={() => setOpenSearch(true)}>
          <Search aria-hidden />
          {t.searchAll}
        </button>
      </div>
      <fieldset ref={track} className="lib-groups selection-line" aria-label={t.group}>
        {groups.map((group, index) => (
          <button
            key={group.pages[0]?.url}
            type="button"
            aria-pressed={selected === index}
            onClick={() => setSelected(index)}
          >
            {group.name}
            <span className="group-count">{group.pages.length}</span>
          </button>
        ))}
      </fieldset>
      <div id="dir-list" ref={panel}>
        {groups.map((group, index) => (
          <div key={group.pages[0]?.url} hidden={selected !== index}>
            {group.pages.map((item) => (
              <Link key={item.url} to={item.url}>
                {item.icon}
                <div>
                  <b>{item.name}</b>
                  <p>{item.description}</p>
                </div>
                <ArrowRight aria-hidden />
              </Link>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
