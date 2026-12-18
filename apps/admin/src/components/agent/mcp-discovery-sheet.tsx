import { useQueryClient } from "@tanstack/react-query";
import { PERMISSIONS } from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Input } from "@workspace/ui/components/input";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { toast } from "@workspace/ui/components/toast";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useHasPermission } from "../../lib/authz";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../lib/query-keys";
import type { AgentMcpServerItem } from "./mcp-server-form-dialog";

type ToolDraft = {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  enabled: boolean;
  riskLevel: "read" | "write";
  isNew: boolean;
  discoveredAt?: string;
};

export interface McpDiscoverySheetProps {
  open: boolean;
  server: AgentMcpServerItem | null;
  onOpenChange: (open: boolean) => void;
}

export function McpDiscoverySheet(props: McpDiscoverySheetProps) {
  if (!props.open || !props.server) return null;
  return (
    <McpDiscoverySheetBody
      key={`${props.server.slug}-${props.server.updatedAt}`}
      onOpenChange={props.onOpenChange}
      open={props.open}
      server={props.server}
    />
  );
}

function McpDiscoverySheetBody({
  open,
  server,
  onOpenChange,
}: {
  open: boolean;
  server: AgentMcpServerItem;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("agent.mcp");
  const tCopilot = useTranslations("shell.copilot");
  const formatDateTime = useAdminDateTime();
  const queryClient = useQueryClient();
  const saveAction = useApiAction();
  const canTest = useHasPermission(PERMISSIONS.AGENT_MCP_TEST);
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_MCP_UPDATE);

  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(server.lastTestError);
  const [testedAt, setTestedAt] = useState<string | null>(server.lastTestedAt);
  const [filterKeyword, setFilterKeyword] = useState("");
  const [drafts, setDrafts] = useState<ToolDraft[]>(() =>
    server.toolPolicy.map((entry) => ({
      name: entry.name,
      description: entry.description ?? "",
      inputSchema: entry.inputSchema,
      enabled: entry.enabled,
      riskLevel: entry.riskLevel,
      isNew: false,
      discoveredAt: entry.discoveredAt,
    })),
  );

  const approvedCount = useMemo(() => drafts.filter((item) => item.enabled).length, [drafts]);

  const visibleDrafts = useMemo(() => {
    const q = filterKeyword.trim().toLowerCase();
    if (!q) return drafts;
    return drafts.filter(
      (item) => item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q),
    );
  }, [drafts, filterKeyword]);

  async function handleRunTest() {
    setTesting(true);
    try {
      const { data, error } = await apiFetchClient.POST("/api/agents/mcp-servers/{slug}/test", {
        params: { path: { slug: server.slug } },
      });
      await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.agentMcpServers);
      if (error || !data) {
        toast.error(t("testRequestFailed"));
        return;
      }
      setTestedAt(data.testedAt);
      setTestError(data.error);
      if (!data.ok) {
        toast.error(t("testFailedToast", { reason: data.error ?? t("testFailedBadge") }));
        return;
      }
      setDrafts((previous) => {
        const prevByName = new Map(previous.map((item) => [item.name, item]));
        return data.tools.map((discovered) => {
          const prev = prevByName.get(discovered.name);
          return {
            name: discovered.name,
            description: discovered.description,
            inputSchema: discovered.inputSchema,
            enabled: prev ? prev.enabled : discovered.enabled,
            riskLevel: prev ? prev.riskLevel : discovered.riskLevel,
            isNew: !discovered.previouslyConfigured,
            discoveredAt: data.testedAt,
          };
        });
      });
      toast.success(t("testSucceeded", { count: data.tools.length }));
    } finally {
      setTesting(false);
    }
  }

  async function handleSavePolicy() {
    const ok = await saveAction.run(
      (api) =>
        api.PUT("/api/agents/mcp-servers/{slug}", {
          params: { path: { slug: server.slug } },
          body: {
            name: server.name,
            description: server.description,
            transport: server.transport,
            url: server.url,
            requiredPermissions: server.requiredPermissions,
            agentIds: server.agentIds.length > 0 ? server.agentIds : ["copilot"],
            timeoutMs: server.timeoutMs,
            status: server.status,
            toolPolicy: drafts.map((item) => ({
              name: item.name,
              enabled: item.enabled,
              riskLevel: item.riskLevel,
              ...(item.description ? { description: item.description } : {}),
              ...(item.inputSchema ? { inputSchema: item.inputSchema } : {}),
              ...(item.discoveredAt ? { discoveredAt: item.discoveredAt } : {}),
            })),
          },
        }),
      {
        fallbackError: t("updateFailed"),
        successMessage: t("policySaved"),
        invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
      },
    );
    if (ok) onOpenChange(false);
  }

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="w-full sm:max-w-2xl" side="right">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span>{t("discoveryTitle")}</span>
            <Badge className="font-mono text-[11px]" variant="secondary">
              {server.slug}
            </Badge>
          </SheetTitle>
          <SheetDescription>{t("discoveryDescription")}</SheetDescription>
        </SheetHeader>

        <SheetBody className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge className="uppercase" variant="outline">
                  {server.transport}
                </Badge>
                <code className="truncate font-mono text-[11px] text-foreground">{server.url}</code>
              </div>
              <div className="text-[11px] text-muted-foreground">
                {testedAt ? formatDateTime(testedAt) : t("neverTested")}
              </div>
            </div>

            {canTest ? (
              <Button
                disabled={testing}
                onClick={() => void handleRunTest()}
                size="sm"
                type="button"
                variant="outline"
              >
                {testing ? t("testing") : t("runTest")}
              </Button>
            ) : null}
          </div>

          {testError ? (
            <Alert variant="destructive">
              <AlertDescription className="text-xs break-words">{testError}</AlertDescription>
            </Alert>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Input
              aria-label={t("toolSearchAria")}
              className="h-8 max-w-xs text-xs"
              onChange={(event) => setFilterKeyword(event.currentTarget.value)}
              placeholder={t("toolSearchPlaceholder")}
              type="search"
              value={filterKeyword}
            />
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {t("approvedSummary", { enabled: approvedCount, total: drafts.length })}
            </span>
          </div>

          {visibleDrafts.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/80 bg-muted/15 px-4 py-8 text-center text-muted-foreground">
              {t("noDiscoveredTools")}
            </div>
          ) : (
            <ScrollArea className="max-h-[420px] rounded-lg border border-border/70 bg-background">
              <div className="divide-y divide-border/60 p-2 pe-3">
                {visibleDrafts.map((tool) => {
                  const checkboxId = `mcp-tool-${server.slug}-${tool.name}`;
                  return (
                    <div className="space-y-2 py-2.5 first:pt-1 last:pb-1" key={tool.name}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <label
                          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5"
                          htmlFor={checkboxId}
                        >
                          <Checkbox
                            checked={tool.enabled}
                            className="mt-0.5"
                            disabled={!canUpdate}
                            id={checkboxId}
                            onCheckedChange={(checked) => {
                              const nextEnabled = checked === true;
                              setDrafts((prev) =>
                                prev.map((item) =>
                                  item.name === tool.name
                                    ? { ...item, enabled: nextEnabled }
                                    : item,
                                ),
                              );
                            }}
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <code className="font-mono text-xs font-medium text-foreground">
                                {tool.name}
                              </code>
                              {tool.isNew ? (
                                <DictBadge variant="info">{t("newToolBadge")}</DictBadge>
                              ) : null}
                            </div>
                            {tool.description ? (
                              <p className="text-xs text-muted-foreground">{tool.description}</p>
                            ) : null}
                          </div>
                        </label>

                        <SegmentedControl<"read" | "write">
                          disabled={!canUpdate || !tool.enabled}
                          onValueChange={(next) => {
                            if (!next) return;
                            setDrafts((prev) =>
                              prev.map((item) =>
                                item.name === tool.name ? { ...item, riskLevel: next } : item,
                              ),
                            );
                          }}
                          size="sm"
                          value={tool.riskLevel}
                        >
                          <SegmentedControlIndicator />
                          <SegmentedControlItem value="read">{t("riskRead")}</SegmentedControlItem>
                          <SegmentedControlItem value="write">
                            {t("riskWrite")}
                          </SegmentedControlItem>
                        </SegmentedControl>
                      </div>

                      {tool.inputSchema ? (
                        <details className="ps-6">
                          <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground">
                            {t("viewSchema")}
                          </summary>
                          <pre className="mt-1.5 max-h-40 overflow-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-[11px] leading-relaxed">
                            {JSON.stringify(tool.inputSchema, null, 2)}
                          </pre>
                        </details>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
          )}
        </SheetBody>

        <SheetFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
            {tCopilot("cancel")}
          </Button>
          {canUpdate ? (
            <Button
              disabled={saveAction.pending}
              onClick={() => void handleSavePolicy()}
              size="sm"
              type="button"
            >
              {t("savePolicy")}
            </Button>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
