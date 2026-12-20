import { Cancel01Icon, Layers01Icon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  AGENT_PAGE_CONTEXT_MAX_FILTERS,
  AGENT_PAGE_CONTEXT_MAX_FILTER_VALUE_LENGTH,
  AGENT_PAGE_CONTEXT_MAX_SELECTED_ID_LENGTH,
  AGENT_PAGE_CONTEXT_MAX_SELECTED_IDS,
  AGENT_PAGE_CONTEXT_MAX_TITLE_LENGTH,
  type AgentPageContext,
  agentPageContextSchema,
  isSensitiveKey,
} from "@tenson/shared";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslations } from "use-intl";

export interface RawAgentPageContext {
  pageKey: string;
  title: string;
  filters?: Record<string, string | number | boolean | null | undefined>;
  selectedIds?: readonly (string | number)[];
}

interface PageContextEntry {
  owner: symbol;
  context: AgentPageContext;
}

interface PageContextActions {
  set: (owner: symbol, context: AgentPageContext) => void;
  clear: (owner: symbol) => void;
}

const PageContextState = createContext<AgentPageContext | null>(null);
const PageContextActionsContext = createContext<PageContextActions | null>(null);

function sanitizeFilters(
  raw: RawAgentPageContext["filters"],
): Record<string, string | number | boolean> | undefined {
  if (!raw) return undefined;
  const entries: Array<[string, string | number | boolean]> = [];
  for (const [key, value] of Object.entries(raw)) {
    if (entries.length >= AGENT_PAGE_CONTEXT_MAX_FILTERS) break;
    if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(key)) continue;
    if (isSensitiveKey(key)) continue;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (!trimmed) continue;
      entries.push([key, trimmed.slice(0, AGENT_PAGE_CONTEXT_MAX_FILTER_VALUE_LENGTH)]);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      entries.push([key, value]);
    } else if (typeof value === "boolean") {
      entries.push([key, value]);
    }
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function sanitizeSelectedIds(raw: RawAgentPageContext["selectedIds"]): string[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  const unique = new Set<string>();
  for (const item of raw) {
    if (unique.size >= AGENT_PAGE_CONTEXT_MAX_SELECTED_IDS) break;
    const id = String(item).trim();
    if (!id || id.length > AGENT_PAGE_CONTEXT_MAX_SELECTED_ID_LENGTH) continue;
    unique.add(id);
  }
  return unique.size > 0 ? [...unique] : undefined;
}

export function sanitizeAgentPageContext(raw: RawAgentPageContext): AgentPageContext | null {
  const title = raw.title.trim().slice(0, AGENT_PAGE_CONTEXT_MAX_TITLE_LENGTH);
  if (!title) return null;
  const filters = sanitizeFilters(raw.filters);
  let selectedIds = sanitizeSelectedIds(raw.selectedIds);
  const candidate: AgentPageContext = {
    pageKey: raw.pageKey,
    title,
    ...(filters ? { filters } : {}),
    ...(selectedIds ? { selectedIds } : {}),
  };
  const parsed = agentPageContextSchema.safeParse(candidate);
  if (parsed.success) return parsed.data;
  while (selectedIds && selectedIds.length > 0) {
    selectedIds = selectedIds.slice(0, -1);
    const trimmed = agentPageContextSchema.safeParse({
      ...candidate,
      selectedIds: selectedIds.length > 0 ? selectedIds : undefined,
    });
    if (trimmed.success) return trimmed.data;
  }
  const minimal = agentPageContextSchema.safeParse({ pageKey: raw.pageKey, title });
  return minimal.success ? minimal.data : null;
}

export function AgentPageContextProvider({ children }: { children: ReactNode }) {
  const [entry, setEntry] = useState<PageContextEntry | null>(null);
  const set = useCallback((owner: symbol, context: AgentPageContext) => {
    setEntry((current) => {
      if (current?.owner === owner && JSON.stringify(current.context) === JSON.stringify(context)) {
        return current;
      }
      return { owner, context };
    });
  }, []);
  const clear = useCallback((owner: symbol) => {
    setEntry((current) => (current?.owner === owner ? null : current));
  }, []);
  const actions = useMemo<PageContextActions>(() => ({ set, clear }), [clear, set]);
  return (
    <PageContextActionsContext value={actions}>
      <PageContextState value={entry?.context ?? null}>{children}</PageContextState>
    </PageContextActionsContext>
  );
}

export function useAgentPageContext(): AgentPageContext | null {
  return useContext(PageContextState);
}

export function useRegisterAgentPageContext(raw: RawAgentPageContext | null) {
  const actions = useContext(PageContextActionsContext);
  const ownerRef = useRef<symbol>(Symbol("agent-page-context"));
  const serialized = raw ? JSON.stringify(raw) : null;
  useEffect(() => {
    if (!actions) return;
    const owner = ownerRef.current;
    if (!serialized) {
      actions.clear(owner);
      return;
    }
    const sanitized = sanitizeAgentPageContext(JSON.parse(serialized) as RawAgentPageContext);
    if (sanitized) actions.set(owner, sanitized);
    else actions.clear(owner);
  }, [actions, serialized]);

  useEffect(() => {
    if (!actions) return;
    const owner = ownerRef.current;
    return () => actions.clear(owner);
  }, [actions]);
}

export function CopilotPageContextChip({
  context,
  dismissed,
  onDismiss,
  onRestore,
}: {
  context: AgentPageContext;
  dismissed: boolean;
  onDismiss: () => void;
  onRestore: () => void;
}) {
  const t = useTranslations("shell.copilot.pageContext");
  const filterCount = context.filters ? Object.keys(context.filters).length : 0;
  const selectedCount = context.selectedIds?.length ?? 0;
  const filterSummary = context.filters
    ? Object.entries(context.filters)
        .map(([key, value]) => `${key}: ${String(value)}`)
        .join(", ")
    : undefined;

  if (dismissed) {
    return (
      <div className="flex items-center px-3 pt-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="h-7 gap-1.5 rounded-full text-xs text-muted-foreground"
          aria-label={t("restore", { title: context.title })}
          onClick={onRestore}
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-3.5"
            icon={PlusSignIcon}
            strokeWidth={2}
          />
          <span className="max-w-56 truncate">{t("dismissed", { title: context.title })}</span>
        </Button>
      </div>
    );
  }

  return (
    <section
      aria-label={t("label")}
      title={filterSummary}
      className="flex items-center justify-between gap-2 px-3 pt-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 py-1 ps-2.5 pe-1 text-xs">
        <HugeiconsIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
          icon={Layers01Icon}
          strokeWidth={2}
        />
        <span className="max-w-44 truncate font-medium">{context.title}</span>
        {selectedCount > 0 ? (
          <Badge variant="secondary" className="px-1.5 py-0 text-[11px] font-normal">
            {t("selected", { count: selectedCount })}
          </Badge>
        ) : null}
        {filterCount > 0 ? (
          <Badge variant="outline" className="px-1.5 py-0 text-[11px] font-normal">
            {t("filters", { count: filterCount })}
          </Badge>
        ) : null}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="size-5 rounded-full"
          aria-label={t("remove")}
          onClick={onDismiss}
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-3"
            icon={Cancel01Icon}
            strokeWidth={2}
          />
        </Button>
      </div>
    </section>
  );
}
