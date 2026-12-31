import {
  Activity01Icon,
  Cancel01Icon,
  Database01Icon,
  Layers01Icon,
  LockIcon,
  RotateLeft01Icon,
  Search01Icon,
  ServerStack01Icon,
  Shield01Icon,
  ShieldKeyIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { Button } from "@tenson/ui/components/button";
import { FieldTitle } from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../../lib/i18n/format";
import type { CacheNamespaceId, CacheNamespaceDescriptor } from "./types";

type NamespaceScope = "all" | "clearable" | "readonly";

const NAMESPACE_ICONS: Record<CacheNamespaceId, IconSvgElement> = {
  authz: ShieldKeyIcon,
  dict: Layers01Icon,
  config: Database01Icon,
  rateLimit: Activity01Icon,
  idempotency: Shield01Icon,
  bull: ServerStack01Icon,
  jobLock: LockIcon,
  storageInspection: Search01Icon,
  sseReplay: RotateLeft01Icon,
  serverNodes: ServerStack01Icon,
  ssoState: ShieldKeyIcon,
  mcpOAuthState: ShieldKeyIcon,
  metering: ShieldKeyIcon,
  agent: ShieldKeyIcon,
  notificationCooldown: Activity01Icon,
};

function NamespaceListSkeleton() {
  return (
    <div className="space-y-1 p-2">
      {[0, 1, 2, 3, 4, 5].map((idx) => (
        <div className="space-y-1.5 rounded-lg border border-transparent px-2.5 py-2" key={idx}>
          <div className="flex items-center gap-2">
            <Skeleton className="size-6 rounded-md" />
            <Skeleton className="h-4 w-28" />
          </div>
          <Skeleton className="ml-8 h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

function NamespaceNavItem({
  spec,
  active,
  onSelect,
}: {
  spec: CacheNamespaceDescriptor;
  active: boolean;
  onSelect: (id: CacheNamespaceId) => void;
}) {
  const t = useTranslations("operations");
  const NamespaceIcon = NAMESPACE_ICONS[spec.id] ?? Database01Icon;
  return (
    <button
      aria-current={active ? "true" : undefined}
      className={cn(
        "group w-full rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active ? "border-border bg-muted/70 shadow-2xs" : "border-transparent hover:bg-muted/45",
      )}
      onClick={() => onSelect(spec.id)}
      type="button"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "inline-flex size-6 shrink-0 items-center justify-center rounded-md transition-colors",
              active
                ? "bg-background text-foreground shadow-2xs"
                : "bg-muted/70 text-muted-foreground group-hover:text-foreground",
            )}
          >
            <HugeiconsIcon aria-hidden icon={NamespaceIcon} size={13} strokeWidth={1.8} />
          </span>
          <span className="truncate text-sm font-medium text-foreground">{spec.label}</span>
        </div>
        {spec.readOnly || spec.sensitive ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {spec.readOnly ? (
              <span
                aria-label={t("readOnly")}
                className="text-muted-foreground/80"
                title={t("readOnly")}
              >
                <HugeiconsIcon aria-hidden icon={LockIcon} size={12} strokeWidth={2} />
              </span>
            ) : null}
            {spec.sensitive ? (
              <span
                aria-label={t("redacted")}
                className="text-amber-600/90 dark:text-amber-400/90"
                title={t("redacted")}
              >
                <HugeiconsIcon aria-hidden icon={Shield01Icon} size={12} strokeWidth={2} />
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="mt-0.5 pl-8">
        <code className="block truncate font-mono text-[11px] text-muted-foreground">
          {spec.prefix}*
        </code>
      </div>
    </button>
  );
}

export function NamespaceSidebar({
  namespaces,
  pending,
  namespaceFilterId,
  selectedNamespace,
  selectNamespace,
}: {
  namespaces: CacheNamespaceDescriptor[];
  pending: boolean;
  namespaceFilterId: string;
  selectedNamespace: CacheNamespaceId;
  selectNamespace: (next: CacheNamespaceId) => void;
}) {
  const t = useTranslations("operations");
  const { formatNumber } = useAdminFormat();
  const [namespaceQuery, setNamespaceQuery] = useState("");
  const [namespaceScope, setNamespaceScope] = useState<NamespaceScope>("all");
  const normalizedNamespaceQuery = namespaceQuery.trim().toLowerCase();
  const filteredNamespaces = namespaces.filter((spec) => {
    if (namespaceScope === "clearable" && spec.readOnly) return false;
    if (namespaceScope === "readonly" && !spec.readOnly) return false;
    if (!normalizedNamespaceQuery) return true;
    return (
      spec.label.toLowerCase().includes(normalizedNamespaceQuery) ||
      spec.id.toLowerCase().includes(normalizedNamespaceQuery) ||
      spec.prefix.toLowerCase().includes(normalizedNamespaceQuery)
    );
  });
  const clearableNamespaces = filteredNamespaces.filter((spec) => !spec.readOnly);
  const readOnlyNamespaces = filteredNamespaces.filter((spec) => spec.readOnly);
  return (
    <aside className="flex flex-col overflow-hidden rounded-xl border bg-card shadow-xs lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)]">
      <div className="shrink-0 space-y-2.5 border-b border-border/70 p-3">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-xs font-medium text-muted-foreground">
            {t("managedNamespaces")}
          </span>
          {namespaces.length > 0 ? (
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground tabular-nums">
              {normalizedNamespaceQuery || namespaceScope !== "all"
                ? `${formatNumber(filteredNamespaces.length)}/${formatNumber(namespaces.length)}`
                : formatNumber(namespaces.length)}
            </span>
          ) : null}
        </div>

        <div className="relative">
          <HugeiconsIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
            icon={Search01Icon}
            size={13}
            strokeWidth={1.8}
          />
          <Input
            aria-label={t("cacheNamespaceSearchPlaceholder")}
            className="h-8 pr-7 pl-8 text-xs md:text-xs"
            onChange={(event) => setNamespaceQuery(event.target.value)}
            placeholder={t("cacheNamespaceSearchPlaceholder")}
            type="text"
            value={namespaceQuery}
          />
          {namespaceQuery ? (
            <button
              aria-label={t("cacheClearFilter")}
              className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() => setNamespaceQuery("")}
              type="button"
            >
              <HugeiconsIcon aria-hidden icon={Cancel01Icon} size={12} strokeWidth={2} />
            </button>
          ) : null}
        </div>

        <div>
          <FieldTitle className="sr-only" id={namespaceFilterId}>
            {t("cacheNamespaceFilterLabel")}
          </FieldTitle>
          <SegmentedControl<NamespaceScope>
            aria-labelledby={namespaceFilterId}
            fullWidth
            onValueChange={(next) => {
              if (next) setNamespaceScope(next);
            }}
            size="sm"
            value={namespaceScope}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="all">{t("cacheNamespaceFilterAll")}</SegmentedControlItem>
            <SegmentedControlItem value="clearable">
              {t("cacheNamespaceFilterClearable")}
            </SegmentedControlItem>
            <SegmentedControlItem value="readonly">
              {t("cacheNamespaceFilterReadOnly")}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>

      {pending && namespaces.length === 0 ? (
        <NamespaceListSkeleton />
      ) : filteredNamespaces.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
          <p className="text-xs text-muted-foreground">{t("cacheNoMatchingNamespaces")}</p>
          <Button
            onClick={() => {
              setNamespaceQuery("");
              setNamespaceScope("all");
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            {t("cacheClearFilter")}
          </Button>
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-3 p-2">
            {namespaceScope === "all" ? (
              <>
                {clearableNamespaces.length > 0 ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      <span>{t("cacheNamespaceGroupClearable")}</span>
                      <span className="font-mono tabular-nums">
                        {formatNumber(clearableNamespaces.length)}
                      </span>
                    </div>
                    {clearableNamespaces.map((spec) => (
                      <NamespaceNavItem
                        active={spec.id === selectedNamespace}
                        key={spec.id}
                        onSelect={selectNamespace}
                        spec={spec}
                      />
                    ))}
                  </div>
                ) : null}
                {readOnlyNamespaces.length > 0 ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      <span>{t("cacheNamespaceGroupReadOnly")}</span>
                      <span className="font-mono tabular-nums">
                        {formatNumber(readOnlyNamespaces.length)}
                      </span>
                    </div>
                    {readOnlyNamespaces.map((spec) => (
                      <NamespaceNavItem
                        active={spec.id === selectedNamespace}
                        key={spec.id}
                        onSelect={selectNamespace}
                        spec={spec}
                      />
                    ))}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="space-y-1">
                {filteredNamespaces.map((spec) => (
                  <NamespaceNavItem
                    active={spec.id === selectedNamespace}
                    key={spec.id}
                    onSelect={selectNamespace}
                    spec={spec}
                  />
                ))}
              </div>
            )}
          </div>
        </ScrollArea>
      )}
    </aside>
  );
}
