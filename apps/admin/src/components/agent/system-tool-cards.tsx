import { parsePartialJSON } from "@tenson/agent/client";
import { AgentToolTrace } from "@tenson/ui/blocks/agent-stream-parts";
import { useTranslations } from "use-intl";

export const SYSTEM_READONLY_TOOL_NAMES = [
  "getDepartmentTree",
  "listRoles",
  "getRole",
  "compareRoles",
  "searchAuditLogs",
  "searchLoginLogs",
  "getSystemSettings",
] as const;

export type SystemReadonlyToolName = (typeof SYSTEM_READONLY_TOOL_NAMES)[number];

const SYSTEM_READONLY_TOOL_SET: ReadonlySet<string> = new Set(SYSTEM_READONLY_TOOL_NAMES);

export function isSystemReadonlyToolName(name: string): name is SystemReadonlyToolName {
  return SYSTEM_READONLY_TOOL_SET.has(name);
}

function parseJsonRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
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

function summarizeResult(
  name: SystemReadonlyToolName,
  output: Record<string, unknown>,
  t: ReturnType<typeof useTranslations<"shell.copilot">>,
): string {
  switch (name) {
    case "getDepartmentTree":
      if (output.found === false) return t("systemTools.notFound");
      return t("systemTools.summary.departments", {
        departments: Number(output.totalDepartments ?? 0),
        members: Number(output.totalMembers ?? 0),
      });
    case "listRoles":
      return t("systemTools.summary.roles", { count: Number(output.total ?? 0) });
    case "getRole":
      if (output.found === false) return t("systemTools.notFound");
      return t("systemTools.summary.roleDetail", {
        count: Array.isArray((output.role as Record<string, unknown> | undefined)?.permissionCodes)
          ? ((output.role as Record<string, unknown>).permissionCodes as unknown[]).length
          : 0,
      });
    case "compareRoles":
      if (output.found === false) return t("systemTools.notFound");
      return t("systemTools.summary.roleDiff", {
        onlyInLeft: Array.isArray(output.onlyInLeft) ? output.onlyInLeft.length : 0,
        onlyInRight: Array.isArray(output.onlyInRight) ? output.onlyInRight.length : 0,
        common: Number(output.commonCount ?? 0),
      });
    case "searchAuditLogs":
    case "searchLoginLogs": {
      const summary = output.summary as Record<string, unknown> | undefined;
      return t("systemTools.summary.logs", {
        total: Number(output.total ?? 0),
        success: Number(summary?.success ?? 0),
        failure: Number(summary?.failure ?? 0),
      });
    }
    case "getSystemSettings":
      return t("systemTools.summary.settings", {
        count: Array.isArray(output.items) ? output.items.length : 0,
      });
  }
}

export function SystemToolTrace({
  part,
  result,
}: {
  part: { name: string; arguments: string; input?: unknown; state?: string };
  result?: { state?: string; outcome?: string; content?: unknown; error?: string };
}) {
  const t = useTranslations("shell.copilot");
  const name = part.name as SystemReadonlyToolName;
  const running = !result || result.state === "streaming";
  const failed = Boolean(
    result && (result.outcome === "denied" || result.outcome === "error" || result.error),
  );
  const status = running ? "running" : failed ? "error" : undefined;
  const parsedOutput = !running && !failed ? parseJsonRecord(result?.content) : null;
  const description = running
    ? t("systemTools.running")
    : result?.outcome === "denied"
      ? t("systemTools.declined")
      : failed
        ? t("systemTools.failed")
        : parsedOutput
          ? summarizeResult(name, parsedOutput, t)
          : t("systemTools.completed");

  const resolvedInput = part.input ?? parsePartialJSON(part.arguments);
  const detailsPayload: Record<string, unknown> = {};
  if (resolvedInput !== undefined) detailsPayload.input = resolvedInput;
  if (result?.error) detailsPayload.error = result.error;
  else if (parsedOutput) detailsPayload.output = parsedOutput;
  else if (result?.content !== undefined) detailsPayload.output = result.content;
  const details = formatJsonPreview(detailsPayload);

  return (
    <AgentToolTrace
      description={description}
      details={details}
      status={status}
      title={t(`systemTools.titles.${name}`)}
    />
  );
}
