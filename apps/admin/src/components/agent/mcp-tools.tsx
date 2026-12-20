import { PERMISSIONS } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { Checkbox } from "@tenson/ui/components/checkbox";
import { FieldTitle } from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { SheetBody, SheetFooter } from "@tenson/ui/components/sheet";
import { useMemo, useState, useRef, useEffect, useEffectEvent } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api-action";
import { useHasPermission } from "../../lib/authz";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import type { AgentMcpServerItem } from "./mcp-server-sheet";

type ToolDraft = AgentMcpServerItem["toolPolicy"][number] & { isNew: boolean };

export function McpTools({
  server,
  active,
  onClose,
}: {
  server: AgentMcpServerItem;
  active: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("agent.mcp");
  const tCopilot = useTranslations("shell.copilot");
  const formatDateTime = useAdminDateTime();
  const testAction = useApiAction();
  const saveAction = useApiAction();
  const canTest = useHasPermission(PERMISSIONS.AGENT_MCP_TEST);
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_MCP_UPDATE);

  const [testError, setTestError] = useState<string | null>(server.lastTestError);
  const [testedAt, setTestedAt] = useState<string | null>(server.lastTestedAt);
  const [filterKeyword, setFilterKeyword] = useState("");
  const [drafts, setDrafts] = useState<ToolDraft[]>(() =>
    server.toolPolicy.map((entry) => ({ ...entry, isNew: false })),
  );

  const approvedCount = useMemo(() => drafts.filter((item) => item.enabled).length, [drafts]);

  const visibleDrafts = useMemo(() => {
    const q = filterKeyword.trim().toLowerCase();
    if (!q) return drafts;
    return drafts.filter(
      (item) => item.name.toLowerCase().includes(q) || item.description?.toLowerCase().includes(q),
    );
  }, [drafts, filterKeyword]);

  async function handleRunTest() {
    await testAction.run(
      (api) =>
        api.POST("/api/agents/mcp-servers/{slug}/test", {
          params: { path: { slug: server.slug } },
        }),
      {
        fallbackError: t("testRequestFailed"),
        notifyError: setTestError,
        invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
        onSuccess: (data) => {
          if (!data) return;
          setTestedAt(data.testedAt);
          setTestError(data.error);
          if (!data.ok) return;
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
        },
      },
    );
  }

  const entered = useRef<AgentMcpServerItem | null>(null);
  const discover = useEffectEvent(handleRunTest);
  useEffect(() => {
    // 切换步骤保留未保存的审批选择。同一份连接配置只自动发现一次。
    if (!active || !canTest || entered.current === server) return;
    entered.current = server;
    if (!server.lastTestedAt || !server.toolPolicy.length) void discover();
  }, [active, server, canTest]);

  async function handleSavePolicy(enable = false) {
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
            agentIds: server.agentIds,
            timeoutMs: server.timeoutMs,
            status: enable ? "active" : server.status,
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
    if (ok) onClose();
  }

  if (!active) return null;
  const busy = testAction.pending || saveAction.pending;
  return (
    <>
      <SheetBody className="space-y-4 px-4 text-xs sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">
                {t(server.transport === "http" ? "transportHttp" : "transportSse")}
              </Badge>
              <code className="truncate font-mono text-[11px] text-foreground">{server.url}</code>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {testedAt ? t("lastTest", { time: formatDateTime(testedAt) }) : t("neverTested")}
            </div>
          </div>

          {canTest ? (
            <Button
              disabled={busy}
              onClick={() => void handleRunTest()}
              size="sm"
              type="button"
              variant="outline"
            >
              {testAction.pending ? t("testing") : t("runTest")}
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
                const riskLabelId = `mcp-tool-risk-${server.slug}-${tool.name}`;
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
                          disabled={busy || !canUpdate}
                          id={checkboxId}
                          onCheckedChange={(checked) => {
                            const nextEnabled = checked === true;
                            setDrafts((prev) =>
                              prev.map((item) =>
                                item.name === tool.name ? { ...item, enabled: nextEnabled } : item,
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

                      <div className="shrink-0">
                        <FieldTitle className="sr-only" id={riskLabelId}>
                          {t("riskLevelLabel", { tool: tool.name })}
                        </FieldTitle>
                        <SegmentedControl<"read" | "write">
                          aria-labelledby={riskLabelId}
                          disabled={busy || !canUpdate || !tool.enabled}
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
                    </div>

                    {tool.inputSchema ? (
                      <details className="ps-6">
                        <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground">
                          {t("viewSchema")}
                        </summary>
                        <ScrollArea className="mt-1.5 max-h-40 rounded-md border border-border/60 bg-muted/30">
                          <pre className="p-2 font-mono text-[11px] leading-relaxed wrap-anywhere whitespace-pre-wrap">
                            {JSON.stringify(tool.inputSchema, null, 2)}
                          </pre>
                        </ScrollArea>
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
        <Button
          onClick={onClose}
          disabled={saveAction.pending}
          size="sm"
          type="button"
          variant="outline"
        >
          {tCopilot("cancel")}
        </Button>
        {canUpdate && server.status === "disabled" && (
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={busy || !drafts.length}
            onClick={() => void handleSavePolicy(true)}
          >
            {t("saveEnable")}
          </Button>
        )}
        {canUpdate ? (
          <Button
            disabled={busy || (!drafts.length && !server.toolPolicy.length)}
            onClick={() => void handleSavePolicy()}
            size="sm"
            type="button"
          >
            {t("savePolicy")}
          </Button>
        ) : null}
      </SheetFooter>
    </>
  );
}
