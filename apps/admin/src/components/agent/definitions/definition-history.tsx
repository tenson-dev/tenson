import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { Button } from "@tenson/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetHeader,
  SheetTitle,
  SheetContent,
} from "@tenson/ui/components/sheet";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useConfirmAction, type ConfirmActionExecutor } from "../../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { useAdminForm } from "../../form/admin-form";
import type { Definition } from "./definition-sheet";

type Labels = ApiComponents["schemas"]["AgentDefinitionConfig"]["bindingSnapshots"];
function display(field: string, value: unknown, labels: Labels) {
  const names =
    field === "skillIds"
      ? labels.skills
      : field === "knowledgeBaseIds"
        ? labels.knowledgeBases
        : field === "mcpServerIds"
          ? labels.mcpServers
          : undefined;
  if (Array.isArray(value))
    return value.map((id) => names?.[String(id)] ?? String(id)).join(", ") || "—";
  if (field === "modelConfig")
    return JSON.stringify(
      value,
      (_key, v: unknown) =>
        typeof v === "string" && Object.hasOwn(labels.models, v) ? labels.models[v] : v,
      2,
    );
  return typeof value === "string" ? value : value == null ? "—" : JSON.stringify(value);
}
const fields = {
  tools: "tools",
  skillIds: "skills",
  mcpServerIds: "mcp",
  knowledgeBaseIds: "knowledgeBases",
  modelConfig: "model",
  modelName: "model",
  delegateAgentSlugs: "delegates",
  maxDelegationDepth: "depth",
  maxDelegationsPerRun: "limit",
  stopAfterWrite: "stopAfterWrite",
  departmentAuditSkill: "departmentAuditSkill",
  codeModeEnabled: "codeMode",
  allowedRoleIds: "roles",
} as const;

export function DefinitionHistory({
  item,
  canUpdate,
  onClose,
  onRepair,
}: {
  item: Definition;
  canUpdate: boolean;
  onClose: () => void;
  onRepair: (value: Definition) => void;
}) {
  const t = useTranslations("agent.definitions");
  const date = useAdminDateTime();
  const path = { slug: item.slug };
  const history = $api.useQuery("get", "/api/agents/definitions/{slug}/versions", {
    params: { path },
  });
  // Rollbacks publish a new version. The newest-first history and the list refetch independently.
  const current = Math.max(
    item.publishedVersion?.versionNumber ?? 0,
    history.data?.[0]?.versionNumber ?? 0,
  );
  const form = useAdminForm({
    defaultValues: {
      from: String(item.draft ? current : Math.max(1, current - 1)),
      to: item.draft ? "draft" : String(current),
      releaseNote: "",
    },
  });
  const { from, to } = useSelector(form.store, (state) => state.values);
  const target = (value: string) => (value === "draft" ? ("draft" as const) : Number(value));
  const diff = $api.useQuery(
    "get",
    "/api/agents/definitions/{slug}/diff",
    { params: { path, query: { from: target(from), to: target(to) } } },
    { enabled: from !== to },
  );
  const items = (history.data ?? []).map((version) => ({
    label: "v" + version.versionNumber,
    value: String(version.versionNumber),
  }));
  if (item.draft) items.unshift({ value: "draft", label: t("draft") });
  const action = useApiAction();
  const replaceDraft = useConfirmAction<number>();
  const [drift, setDrift] = useState<{ version: number; messages: string[] } | null>(null);
  const messages = {
    fallbackError: t("saveFailed"),
    successMessage: t("saved"),
    invalidateKeys: INVALIDATE_SCOPES.agentDefinitions,
  };
  const repair: ConfirmActionExecutor<number> = (versionNumber, run) =>
    run(
      (api) =>
        api.POST("/api/agents/definitions/{slug}/draft/load", {
          params: { path },
          body: { versionNumber },
        }),
      {
        ...messages,
        onSuccess: (value) => {
          if (value) onRepair(value);
        },
      },
    );
  function fieldName(key: string) {
    return Object.hasOwn(fields, key) ? t(fields[key as keyof typeof fields]) : key;
  }
  function rollback(versionNumber: number) {
    setDrift(null);
    void action.run(
      async (api) => {
        const result = await api.POST("/api/agents/definitions/{slug}/rollback", {
          params: { path },
          body: { versionNumber, releaseNote: form.state.values.releaseNote },
        });
        if (result.error && result.response.status === 409 && Array.isArray(result.error.details)) {
          setDrift({
            version: versionNumber,
            messages: result.error.details.map((issue) =>
              [fieldName(issue.field), issue.reference, issue.reason].filter(Boolean).join(" · "),
            ),
          });
        }
        return result;
      },
      { ...messages, onSuccess: onClose },
    );
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !action.pending) onClose();
      }}
    >
      <SheetContent className="data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>
            {t("history")} · {item.name}
          </SheetTitle>
        </SheetHeader>
        <SheetBody className="space-y-5 px-4 text-sm sm:px-6">
          <form.AppForm>
            {history.isError && (
              <QueryErrorAlert message={t("loadFailed")} onRetry={() => void history.refetch()} />
            )}
            {history.data && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  {(["from", "to"] as const).map((key) => (
                    <form.AppField key={key} name={key}>
                      {(field) => (
                        <field.Select
                          label={t(key)}
                          items={items}
                          onValueChange={(value) => field.handleChange(value)}
                        />
                      )}
                    </form.AppField>
                  ))}
                </div>
                {diff.isError && (
                  <QueryErrorAlert message={t("loadFailed")} onRetry={() => void diff.refetch()} />
                )}
                {from !== to && diff.data && (
                  <section className="space-y-3">
                    {diff.data.fields.map((change) => (
                      <div key={change.field}>
                        <div className="mb-1 font-medium">{fieldName(change.field)}</div>
                        <div className="grid grid-cols-2 gap-3 text-xs">
                          <del className="wrap-anywhere whitespace-pre-wrap text-muted-foreground">
                            {display(change.field, change.before, diff.data.before)}
                          </del>
                          <ins className="wrap-anywhere whitespace-pre-wrap no-underline">
                            {display(change.field, change.after, diff.data.after)}
                          </ins>
                        </div>
                      </div>
                    ))}
                    {diff.data.systemPrompt.some((entry) => entry.kind !== "unchanged") ? (
                      <div>
                        <h3 className="mb-1 font-medium">{t("prompt")}</h3>
                        <pre className="rounded-lg border py-2 text-xs wrap-anywhere whitespace-pre-wrap">
                          {diff.data.systemPrompt.map(({ kind, line }, index) => (
                            <span
                              key={index}
                              className={
                                kind === "added"
                                  ? "block bg-emerald-500/10 px-2"
                                  : kind === "removed"
                                    ? "block bg-destructive/10 px-2"
                                    : "block px-2 text-muted-foreground"
                              }
                            >
                              {kind === "added" ? "+ " : kind === "removed" ? "- " : "  "}
                              {line}
                            </span>
                          ))}
                        </pre>
                      </div>
                    ) : (
                      !diff.data.fields.length && (
                        <p className="text-muted-foreground">{t("identical")}</p>
                      )
                    )}
                  </section>
                )}
                {canUpdate && current > 1 && (
                  <form.AppField name="releaseNote">
                    {(field) => (
                      <field.Text
                        label={t("rollbackNote")}
                        placeholder={t("rollbackNotePlaceholder")}
                        maxLength={1024}
                      />
                    )}
                  </form.AppField>
                )}
                <ol className="divide-y border-t">
                  {history.data.map((version) => (
                    <li key={version.versionNumber} className="space-y-2 py-3">
                      <div className="flex items-center gap-2">
                        <strong>v{version.versionNumber}</strong>
                        <span className="flex-1 text-xs text-muted-foreground">
                          {date(version.createdAt)}
                          {version.rolledBackFromVersion &&
                            " · " + t("restored", { number: version.rolledBackFromVersion })}
                        </span>
                        {version.versionNumber === current ? (
                          <span className="text-xs">{t("published")}</span>
                        ) : (
                          canUpdate && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={action.pending}
                              onClick={() => rollback(version.versionNumber)}
                            >
                              {t("rollback", { number: version.versionNumber })}
                            </Button>
                          )
                        )}
                      </div>
                      {version.releaseNote && (
                        <p className="wrap-anywhere whitespace-pre-wrap">{version.releaseNote}</p>
                      )}
                      {drift?.version === version.versionNumber && (
                        <div
                          role="alert"
                          className="space-y-2 rounded-lg border border-destructive/40 p-3"
                        >
                          {drift.messages.map((message, i) => (
                            <p key={i}>{message}</p>
                          ))}
                          <Button
                            size="sm"
                            disabled={action.pending}
                            onClick={() => {
                              if (item.draft) replaceDraft.request(version.versionNumber);
                              else void repair(version.versionNumber, action.run);
                            }}
                          >
                            {t(item.draft ? "replaceDraft" : "repair")}
                          </Button>
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              </>
            )}
          </form.AppForm>
        </SheetBody>
      </SheetContent>
      <ConfirmActionDialog
        controller={replaceDraft}
        title={t("replaceDraft")}
        description={t("discardHint")}
        confirmText={t("confirmReplaceDraft")}
        onConfirm={repair}
      />
    </Sheet>
  );
}
