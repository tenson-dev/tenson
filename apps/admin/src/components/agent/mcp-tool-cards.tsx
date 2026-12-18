import { parsePartialJSON } from "@workspace/agent/client";
import { AgentToolTrace } from "@workspace/ui/blocks/agent-stream-parts";
import { HitlApprovalCard } from "@workspace/ui/blocks/hitl-approval-card";
import { Badge } from "@workspace/ui/components/badge";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { useTranslations } from "use-intl";

export function isMcpToolName(name: string): boolean {
  return name.startsWith("mcp__");
}

export function parseMcpToolName(fullName: string): {
  serverSlug: string;
  toolName: string;
  displayName: string;
} {
  if (fullName.startsWith("mcp__")) {
    const rest = fullName.slice(5);
    const sep = rest.indexOf("__");
    if (sep > 0) {
      const serverSlug = rest.slice(0, sep);
      const toolName = rest.slice(sep + 2);
      return { serverSlug, toolName, displayName: `${serverSlug} / ${toolName}` };
    }
  }
  return { serverSlug: "mcp", toolName: fullName, displayName: fullName };
}

function formatJsonPreview(value: unknown, maxLength = 4000): string | undefined {
  if (value === undefined || value === null) return undefined;
  let text: string;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    try {
      text = JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      text = trimmed;
    }
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      return undefined;
    }
  }
  return text.length > maxLength ? `${text.slice(0, maxLength)}\n…` : text;
}

export interface GenericMcpInterruptLike {
  id: string;
  toolName: string;
  status: string;
  canResolve: boolean;
  originalArgs: unknown;
  resolveInterrupt: (approved: boolean, options?: { payload?: Record<string, unknown> }) => void;
}

export function GenericMcpApproval({ interrupt }: { interrupt: GenericMcpInterruptLike }) {
  const t = useTranslations("shell.copilot");
  const parsed = parseMcpToolName(interrupt.toolName);
  const disabled = !interrupt.canResolve || !["pending", "error"].includes(interrupt.status);
  const formattedArgs = formatJsonPreview(interrupt.originalArgs);

  return (
    <HitlApprovalCard
      cancelLabel={t("reject")}
      changes={[]}
      disabled={disabled}
      onCancel={() => interrupt.resolveInterrupt(false, { payload: {} })}
      onSubmit={() => interrupt.resolveInterrupt(true, { payload: {} })}
      submitLabel={t("approve")}
      title={t("mcpApprovalTitle")}
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge className="font-mono text-[11px]" variant="secondary">
            {parsed.serverSlug}
          </Badge>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
            {parsed.toolName}
          </code>
        </div>
        {isMcpToolName(interrupt.toolName) ? (
          <code className="block font-mono text-[11px] break-all text-muted-foreground select-all">
            {interrupt.toolName}
          </code>
        ) : null}
      </div>

      {formattedArgs ? (
        <div className="space-y-1">
          <p className="text-[11px] font-medium text-muted-foreground">{t("mcpApprovalArgs")}</p>
          <ScrollArea className="max-h-48 rounded-lg border border-border/70 bg-muted/40">
            <pre className="p-2.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-foreground">
              {formattedArgs}
            </pre>
          </ScrollArea>
        </div>
      ) : null}

      <p className="text-xs wrap-anywhere text-muted-foreground select-all">
        {t("approvalId", { id: interrupt.id })}
      </p>
    </HitlApprovalCard>
  );
}

export interface GenericMcpToolPartLike {
  name: string;
  arguments: string;
  input?: unknown;
  state?: string;
}

export interface GenericMcpToolResultLike {
  state?: string;
  outcome?: string;
  content?: unknown;
  error?: string;
}

export function GenericMcpToolTrace({
  part,
  result,
}: {
  part: GenericMcpToolPartLike;
  result?: GenericMcpToolResultLike;
}) {
  const t = useTranslations("shell.copilot");
  const parsed = parseMcpToolName(part.name);
  const running = !result || result.state === "streaming";
  const failed = Boolean(
    result && (result.outcome === "denied" || result.outcome === "error" || result.error),
  );

  const status = running ? "running" : failed ? "error" : undefined;
  const description = running
    ? t("mcpToolRunning")
    : result?.outcome === "denied"
      ? t("mcpToolDeclined")
      : failed
        ? t("mcpToolFailed")
        : t("mcpToolCompleted");

  const resolvedInput = part.input ?? parsePartialJSON(part.arguments);
  const detailsPayload: Record<string, unknown> = { tool: part.name };
  if (resolvedInput !== undefined) detailsPayload.input = resolvedInput;
  if (result?.error) detailsPayload.error = result.error;
  else if (result?.content !== undefined) detailsPayload.output = result.content;

  return (
    <AgentToolTrace
      description={description}
      details={formatJsonPreview(detailsPayload)}
      status={status}
      title={parsed.displayName}
    />
  );
}
