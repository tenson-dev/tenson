import { Download04Icon, Folder01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { skillScriptLanguage } from "@tenson/shared";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { useAdminFormat } from "../../../lib/i18n/format";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { SkillBadges, type Skill } from "./skill-summary";

const directories = {
  skill: "",
  reference: "references/",
  script: "scripts/",
  asset: "assets/",
  other: "",
};

export function SkillFilesSheet({
  item,
  sandboxEnabled,
  onClose,
  onExport,
  exporting,
}: {
  item: Skill;
  sandboxEnabled: boolean | undefined;
  onClose: () => void;
  onExport: () => void;
  exporting: boolean;
}) {
  const t = useTranslations("agent.skills");
  const { formatBytes } = useAdminFormat();
  const [selected, setSelected] = useState("SKILL.md");
  const path = { slug: item.slug };
  const tree = $api.useQuery(
    "get",
    "/api/agents/skills/{slug}/files",
    { params: { path } },
    { gcTime: 0 },
  );
  const groups = Map.groupBy(tree.data?.files ?? [], (file) => file.kind);
  const preview = $api.useQuery(
    "get",
    "/api/agents/skills/{slug}/files/content",
    { params: { path, query: { path: selected } } },
    { enabled: !!tree.data, gcTime: 0 },
  );
  const file = preview.data;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="right"
        className="data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        <SheetHeader>
          <div className="flex items-center justify-between gap-2">
            <SheetTitle className="truncate" title={item.name}>
              {item.name}
            </SheetTitle>
            <Button size="sm" disabled={exporting} onClick={onExport}>
              <HugeiconsIcon aria-hidden icon={Download04Icon} />
              {t("exportZip")}
            </Button>
          </div>
          <SheetDescription className="flex flex-wrap items-center gap-2">
            {item.name !== item.slug && <code className="truncate text-xs">{item.slug}</code>}
            <SkillBadges item={item} />
          </SheetDescription>
        </SheetHeader>
        {tree.isError ? (
          <QueryErrorAlert
            className="m-4"
            message={t("filesFailed")}
            onRetry={() => void tree.refetch()}
          />
        ) : (
          <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,35%)_minmax(0,1fr)] sm:grid-cols-[15rem_minmax(0,1fr)] sm:grid-rows-1">
            <ScrollArea className="min-h-0 border-b bg-muted/25 sm:border-r sm:border-b-0">
              <nav className="space-y-3 p-3" aria-label={t("viewFiles")}>
                {tree.isPending && <Skeleton className="h-8" />}
                {Array.from(groups, ([kind, files]) => (
                  <div key={kind}>
                    {kind !== "skill" && (
                      <h3 className="mb-1 flex items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground">
                        <HugeiconsIcon aria-hidden icon={Folder01Icon} className="size-4" />
                        {kind === "other" ? t("otherFiles") : directories[kind]}
                      </h3>
                    )}
                    {files.map((entry) => (
                      <Button
                        key={entry.path}
                        aria-label={entry.path}
                        title={entry.path}
                        aria-pressed={entry.path === selected}
                        variant={entry.path === selected ? "secondary" : "ghost"}
                        size="sm"
                        className="w-full justify-between gap-2 px-2 font-normal"
                        onClick={() => setSelected(entry.path)}
                      >
                        <span className="truncate font-mono text-xs">
                          {entry.path.slice(directories[kind].length)}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                          {formatBytes(entry.sizeBytes)}
                        </span>
                      </Button>
                    ))}
                  </div>
                ))}
              </nav>
            </ScrollArea>
            <section className="flex min-h-0 min-w-0 flex-col" aria-label={selected}>
              <div className="border-b px-4 py-3 font-mono text-xs break-all">{selected}</div>
              <ScrollArea key={selected} className="min-h-0 flex-1">
                <div className="space-y-4 p-4">
                  {preview.isError && (
                    <QueryErrorAlert
                      message={t("filesFailed")}
                      onRetry={() => void preview.refetch()}
                    />
                  )}
                  {preview.isPending && <Skeleton className="h-24" />}
                  {file?.kind === "script" && sandboxEnabled !== undefined && (
                    <Alert>
                      <AlertDescription>
                        {t(
                          !sandboxEnabled
                            ? "archivedScripts"
                            : skillScriptLanguage(file.path)
                              ? "scriptsReady"
                              : "unsupportedScript",
                        )}
                      </AlertDescription>
                    </Alert>
                  )}
                  {file &&
                    (file.isText ? (
                      <pre className="font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap">
                        {file.content}
                      </pre>
                    ) : (
                      <div className="rounded-xl border border-dashed bg-muted/25 p-6 text-center text-muted-foreground">
                        {t("binaryFile", { size: formatBytes(file.sizeBytes) })}
                      </div>
                    ))}
                </div>
              </ScrollArea>
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
