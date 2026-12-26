import { hash } from "node:crypto";

import { redactSensitiveData } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { diffLines } from "diff";

import { createApiTranslator } from "../../../lib/http/i18n";
import {
  exportedRunSchema,
  runBundleSchema,
  type AgentRunDetailDto,
  type RunBundle,
} from "./schema";

export function buildRunBundle(primaryRunId: string, details: AgentRunDetailDto[]): RunBundle {
  // The shared redactor masks all apiKey* fields. Retain only the boolean
  // narrowing decision, without exempting any credential keys from redaction.
  const projected = details.map(({ authzSnapshot, ...detail }) => ({
    ...detail,
    authzSnapshot: authzSnapshot && { ...authzSnapshot, scopeNarrowed: authzSnapshot.apiKeyScoped },
  }));
  const runs = exportedRunSchema.array().parse(redactSensitiveData(projected));
  return runBundleSchema.parse({
    meta: {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      primaryRunId,
      chainedRunCount: runs.length,
      sha256: hash("sha256", JSON.stringify(runs)),
    },
    runs,
  });
}

// Keep evidence literal even if a document title or tool result contains Markdown or HTML.
function literal(value: string) {
  const fence = "`".repeat(
    1 + Math.max(0, ...Array.from(value.matchAll(/`+/g), (m) => m[0].length)),
  );
  return fence + " " + value.replaceAll(/[\r\n]+/g, " ") + " " + fence;
}

function block(value: string) {
  return "\n    " + value.replaceAll("\n", "\n    ") + "\n";
}

function pretty(value: unknown) {
  return JSON.stringify(value, null, 2);
}

export function renderRunReport({ meta, runs }: RunBundle, locale: Locale) {
  const t = createApiTranslator(locale);
  const lines = [
    `# ${t("runReport.title")} · ${literal(meta.primaryRunId)}`,
    "",
    `${meta.exportedAt} · ${t("runReport.count", { count: meta.chainedRunCount })}`,
    "",
    `SHA-256 (JSON) · ${literal(meta.sha256)}`,
  ];
  for (const run of runs) {
    lines.push(
      "",
      `## ${literal(run.runId)} · ${run.status}`,
      "",
      `${literal(run.agentId)} · ${run.definitionVersionNumber === null ? "—" : "v" + run.definitionVersionNumber} · ${run.startedAt} → ${run.finishedAt ?? "—"}`,
      "",
      `### ${t("runReport.auth")}`,
      "",
      block(pretty(run.authzSnapshot)),
      `### ${t("runReport.tools")} (${run.toolCalls.length})`,
    );
    for (const call of run.toolCalls) {
      const path = [...call.delegationPath.slice(0, -1), call.agentSlug].map(literal).join(" → ");
      lines.push(
        "",
        `#### ${call.sequence}. ${literal(call.toolName)} · ${call.kind}`,
        "",
        [
          path + " v" + call.definitionVersionNumber,
          literal(call.status),
          call.riskLevel && literal(call.riskLevel),
          call.durationMs + " ms",
          call.fromCache && t("runReport.cached"),
          call.interruptId && literal(call.interruptId),
        ]
          .filter(Boolean)
          .join(" · "),
        block(
          pretty({
            toolCallId: call.toolCallId,
            args: call.argsSummary,
            argsOriginalBytes: call.argsOriginalBytes,
            argsTruncated: call.argsTruncated,
            output: call.outputSummary,
            outputOriginalBytes: call.outputOriginalBytes,
            outputTruncated: call.outputTruncated,
            errorCode: call.errorCode,
            errorMessage: call.errorMessage,
          }),
        ),
      );
    }
    lines.push("", `### ${t("runReport.sources")} (${run.retrievals.length})`);
    for (const hit of run.retrievals) {
      const { excerpt, excerptRedacted, documentName, knowledgeBaseName, ...citation } = hit;
      lines.push(
        "",
        `#### ${hit.sequence}. ${literal(knowledgeBaseName)} · ${literal(documentName)}`,
        "",
        excerptRedacted ? t("runReport.masked") : literal(excerpt ?? ""),
        block(pretty(citation)),
      );
    }
    lines.push("", `### ${t("runReport.approvals")} (${run.interrupts.length})`);
    for (const { originalArgs, editedArgs, ...approval } of run.interrupts) {
      lines.push(
        "",
        `#### ${literal(approval.interruptId)} · ${literal(approval.decision ?? approval.status)}`,
        block(pretty(approval)),
      );
      if (editedArgs === null) {
        if (originalArgs !== null) lines.push(block(pretty(originalArgs)));
      } else {
        const changes = diffLines(pretty(originalArgs), pretty(editedArgs));
        lines.push(
          t("runReport.diff"),
          block(
            changes
              .flatMap((part) =>
                part.value
                  .trimEnd()
                  .split("\n")
                  .map((line) => (part.added ? "+ " : part.removed ? "- " : "  ") + line),
              )
              .join("\n"),
          ),
        );
      }
    }
  }
  return lines.join("\n") + "\n";
}
