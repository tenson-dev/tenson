import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { Badge } from "@tenson/ui/components/badge";
import { Checkbox } from "@tenson/ui/components/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@tenson/ui/components/input-group";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

export type ModelDiscovery = ApiComponents["schemas"]["AgentModelDiscovery"];

export function ModelDiscoveryList({
  directory,
  added,
  selected,
  onChange,
}: {
  directory: ModelDiscovery;
  added: Set<string>;
  selected: string[];
  onChange: (names: string[]) => void;
}) {
  const t = useTranslations("agent.models");
  const prefix = useId();
  const [query, setQuery] = useState("");
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    results.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const keyword = query.trim().toLowerCase();
  const picked = new Set(selected);
  const visible = directory.items.filter(
    ({ name, displayName }) =>
      name.toLowerCase().includes(keyword) || displayName.toLowerCase().includes(keyword),
  );
  return (
    <div ref={results} className="scroll-mb-4 space-y-3">
      <p className="text-xs text-muted-foreground">{t(`${directory.source}Catalog`)}</p>
      {directory.items.length ? (
        <div className="flex items-center justify-between gap-2">
          <InputGroup className="h-8 min-w-0 flex-1 border-input bg-background shadow-xs">
            <InputGroupInput
              type="search"
              className="text-sm"
              placeholder={t("searchDiscovered")}
              aria-label={t("searchDiscovered")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
            />
            <InputGroupAddon>
              <HugeiconsIcon aria-hidden icon={Search01Icon} />
            </InputGroupAddon>
          </InputGroup>
          <Badge variant="secondary" className="shrink-0 tabular-nums">
            <output>
              {t("discoveryCount", { selected: selected.length, total: directory.items.length })}
            </output>
          </Badge>
        </div>
      ) : null}
      {visible.length ? (
        <ScrollArea className="max-h-64 rounded-lg border bg-background">
          <div className="divide-y px-2 pe-3">
            {visible.map(({ name, displayName, supportsVision }, index) => {
              const id = `${prefix}-${index}`;
              const exists = added.has(name);
              return (
                <label
                  key={name}
                  htmlFor={id}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1.5 py-2 transition-colors hover:bg-muted/40 has-disabled:cursor-default has-disabled:text-muted-foreground has-disabled:hover:bg-transparent has-data-checked:bg-primary/5"
                >
                  <Checkbox
                    id={id}
                    checked={picked.has(name)}
                    disabled={exists}
                    onCheckedChange={(checked) => {
                      onChange(
                        checked ? [...selected, name] : selected.filter((value) => value !== name),
                      );
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    {displayName && displayName !== name ? (
                      <span className="block text-sm font-medium break-all">{displayName}</span>
                    ) : null}
                    <code className="block text-xs break-all">{name}</code>
                  </span>
                  {supportsVision ? (
                    <Badge variant="outline" className="shrink-0 rounded-sm">
                      {t("vision")}
                    </Badge>
                  ) : null}
                  {exists ? <Badge variant="secondary">{t("alreadyAdded")}</Badge> : null}
                </label>
              );
            })}
          </div>
        </ScrollArea>
      ) : (
        <output className="block rounded-lg border border-dashed bg-background py-6 text-center text-sm text-muted-foreground">
          {t(directory.items.length ? "noResults" : "directoryEmpty")}
        </output>
      )}
    </div>
  );
}
