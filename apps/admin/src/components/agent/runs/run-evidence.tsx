import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import {
  parseContentDispositionFileName,
  triggerBrowserBlobDownload,
} from "../../../lib/api/file-transfer";
import { useAdminFormat } from "../../../lib/i18n/format";
import { KnowledgeLocation } from "../knowledge/knowledge-location";
import { formatAgentRunDuration } from "./run-duration";
import type { AgentRunDetail } from "./run-types";

export function RunExport({ runId }: { runId: string }) {
  const t = useTranslations("agent.runs");
  const { run, pending } = useApiAction();
  function download(format: "json" | "markdown") {
    void run(
      async (api) => {
        const result = await api.GET("/api/agent/runs/{runId}/export", {
          params: { path: { runId }, query: { format } },
          parseAs: "blob",
        });
        if (result.data) {
          const name = parseContentDispositionFileName(
            result.response.headers.get("content-disposition"),
            `tenson-run-evidence-${runId}.${format === "json" ? "json" : "md"}`,
          );
          triggerBrowserBlobDownload(result.data, name);
        }
        return result;
      },
      { fallbackError: t("exportFailed"), networkError: t("exportFailed") },
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {(["json", "markdown"] as const).map((format) => (
        <Button
          key={format}
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => download(format)}
        >
          {t("export", { format: format === "json" ? "JSON" : "Markdown" })}
        </Button>
      ))}
    </div>
  );
}

export function RunAuthorization({ detail }: { detail: AgentRunDetail }) {
  const t = useTranslations("agent.runs");
  const scope = useTranslations("dataScopes");
  const snapshot = detail.authzSnapshot;
  return (
    <section className="space-y-2">
      {snapshot && <h3 className="text-sm font-medium">{t("snapshot")}</h3>}
      <dl className="grid gap-3 rounded-xl border p-3.5 wrap-anywhere sm:grid-cols-2 [&_dt]:mb-1 [&_dt]:text-muted-foreground">
        <div>
          <dt>{t("fieldActor")}</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            {detail.userName ?? detail.username}
            {detail.userArchived && <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>}
            {snapshot?.isSuperAdmin && <DictBadge variant="info">{t("superAdmin")}</DictBadge>}
            <code className="basis-full font-mono text-xs text-muted-foreground">
              {snapshot ? snapshot.userId : detail.userId}
            </code>
          </dd>
        </div>
        <div>
          <dt>{t("fieldDepartment")}</dt>
          <dd>
            {snapshot ? (snapshot.deptName ?? snapshot.deptId ?? "—") : (detail.deptName ?? "—")}
          </dd>
        </div>
        {snapshot && (
          <>
            <div>
              <dt>{t("channel")}</dt>
              <dd>
                {t(`channels.${snapshot.authChannel}`)}{" "}
                {snapshot.apiKeyScoped && (
                  <DictBadge variant="secondary">{t("narrowed")}</DictBadge>
                )}
              </dd>
            </div>
            <div>
              <dt>{t("permissions")}</dt>
              <dd>{snapshot.permissionCount}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt>{t("roles")}</dt>
              <dd>
                <ul className="space-y-1">
                  {snapshot.roleCodes.map((code) => (
                    <li key={code} className="flex flex-wrap gap-2">
                      <code>{code}</code>
                      {snapshot.dataScopes
                        .filter((rule) => rule.roleCode === code)
                        .map((rule) => (
                          <span key={rule.dataScope}>
                            {scope(rule.dataScope)}{" "}
                            {rule.dataScope === "CUSTOM" &&
                              t("customCount", { count: rule.customDeptCount })}
                          </span>
                        ))}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          </>
        )}
      </dl>
    </section>
  );
}

type Call = AgentRunDetail["toolCalls"][number];

function Summary({
  label,
  value,
  truncated,
  bytes,
}: {
  label: string;
  value: unknown;
  truncated: boolean;
  bytes: number | null;
}) {
  const t = useTranslations("agent.runs");
  const { formatBytes } = useAdminFormat();
  if (value == null) return null;
  return (
    <details>
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
        {label} {bytes !== null && t("originalSize", { size: formatBytes(bytes) })}{" "}
        {truncated && <DictBadge variant="warning">{t("truncated")}</DictBadge>}
      </summary>
      <ScrollArea className="mt-1 max-h-48 rounded-md bg-muted/40">
        <pre className="p-2 font-mono text-[11px] wrap-anywhere whitespace-pre-wrap">
          {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
        </pre>
      </ScrollArea>
    </details>
  );
}

function ToolCall({ call, linked }: { call: Call; linked: boolean }) {
  const t = useTranslations("agent.runs");
  const { formatNumber } = useAdminFormat();
  return (
    <li id={`tool-${call.sequence}`} className="space-y-2 p-3">
      {call.delegationPath.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 font-mono text-muted-foreground">
          {call.delegationPath.join(" → ")}{" "}
          <DictBadge variant="secondary">{`v${call.definitionVersionNumber}`}</DictBadge>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">{call.sequence}.</span>
        <code className="font-medium">{call.toolName}</code>
        <DictBadge variant="secondary">{t(`kinds.${call.kind}`)}</DictBadge>
        {call.riskLevel && <span>{t("risk", { level: call.riskLevel })}</span>}
        <DictBadge variant={call.status === "failed" ? "destructive" : "default"}>
          {t("callStatus", { status: call.status })}
        </DictBadge>
        {call.fromCache && <DictBadge variant="info">{t("cached")}</DictBadge>}
        <span className="ms-auto tabular-nums">
          {formatAgentRunDuration(call.durationMs, formatNumber, "")}
        </span>
      </div>
      {call.interruptId &&
        (linked ? (
          <a className="inline-flex hover:underline" href={`#interrupt-${call.interruptId}`}>
            <DictBadge variant="warning">{call.interruptId}</DictBadge>
          </a>
        ) : (
          <DictBadge variant="warning">{call.interruptId}</DictBadge>
        ))}
      {call.errorCode || call.errorMessage ? (
        <p className="text-destructive">
          {call.errorCode} {call.errorMessage}
        </p>
      ) : null}
      <Summary
        label={t("args")}
        value={call.argsSummary}
        truncated={call.argsTruncated}
        bytes={call.argsOriginalBytes}
      />
      <Summary
        label={t("output")}
        value={call.outputSummary}
        truncated={call.outputTruncated}
        bytes={call.outputOriginalBytes}
      />
    </li>
  );
}

export function RunTimeline({ detail }: { detail: AgentRunDetail }) {
  const t = useTranslations("agent.runs");
  const { formatNumber } = useAdminFormat();
  const { toolCalls, retrievals, interrupts } = detail;
  // Calls are numbered at dispatch and citations at retrieval. Their sequence
  // numbers are independent, and nested agents can reuse a tool call ID.
  const sourceKey = (item: Pick<Call, "toolCallId" | "delegationPath">) =>
    JSON.stringify([item.delegationPath, item.toolCallId]);
  const callsBySource = new Map(toolCalls.map((call) => [sourceKey(call), call.sequence]));
  if (!toolCalls.length && !retrievals.length) return null;
  return (
    <section className="space-y-2 wrap-anywhere">
      <h3 className="text-sm font-medium">{t("timeline")}</h3>
      {toolCalls.length > 0 && (
        <ol className="divide-y rounded-xl border bg-card">
          {toolCalls.map((call) => (
            <ToolCall
              key={call.sequence}
              call={call}
              linked={interrupts.some((item) => item.interruptId === call.interruptId)}
            />
          ))}
        </ol>
      )}
      {retrievals.length > 0 && (
        <>
          <h4 className="pt-2 font-medium">{t("citations")}</h4>
          <ol className="divide-y rounded-xl border">
            {retrievals.map((hit) => {
              const sequence = callsBySource.get(sourceKey(hit));
              return (
                <li className="space-y-1.5 p-3" key={hit.sequence}>
                  <div className="font-medium">
                    {hit.sequence}. {hit.knowledgeBaseName} · <span>{hit.documentName}</span>
                  </div>
                  {sequence !== undefined && (
                    <a className="me-2 underline underline-offset-2" href={`#tool-${sequence}`}>
                      {t("sourceCall", { sequence })}
                    </a>
                  )}
                  <KnowledgeLocation {...hit} />
                  <p className="text-muted-foreground">
                    {t("hybrid", {
                      score: formatNumber(hit.hybridScore, { maximumFractionDigits: 4 }),
                    })}
                    {hit.rerankScore !== null &&
                      t("rerank", {
                        score: formatNumber(hit.rerankScore, { maximumFractionDigits: 4 }),
                      })}
                  </p>
                  {hit.excerptRedacted ? (
                    <p className="text-muted-foreground">{t("masked")}</p>
                  ) : (
                    <blockquote className="border-s-2 ps-3 whitespace-pre-wrap">
                      {hit.excerpt}
                    </blockquote>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
