import { AlertCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { delegationDepth, delegationsPerRun, resolveModelProtocol } from "@tenson/shared";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { Tabs, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../../lib/api/api-action";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { useAdminForm, useDialogFormAction } from "../../form/admin-form";
import { useEffortOptions } from "../models/model-catalog";
import { ModelFallbackFields } from "../models/model-fallback-fields";

export type Definition = ApiComponents["schemas"]["AgentDefinition"];
type Options = ApiComponents["schemas"]["AgentDefinitionOptions"];
type Input = Omit<Definition, "isBuiltin" | "draft" | "publishedVersion"> &
  Omit<ApiComponents["schemas"]["AgentDefinitionConfig"], "bindingSnapshots" | "modelName">;
const initial: Input = {
  slug: "",
  name: "",
  description: "",
  systemPrompt: "",
  status: "active",
  modelConfig: null,
  tools: [],
  codeModeEnabled: false,
  departmentAuditSkill: false,
  delegateAgentSlugs: [],
  maxDelegationDepth: 2,
  maxDelegationsPerRun: 5,
  stopAfterWrite: null,
  skillIds: [],
  mcpServerIds: [],
  knowledgeBaseIds: [],
  allowedRoleIds: [],
};
const choices = (rows: Options["skills"]) =>
  rows.map((row) => ({ value: row.id, label: row.name }));

export function DefinitionSheet({
  editing,
  options,
  onClose,
}: {
  editing: Definition | null;
  options: Options;
  onClose: () => void;
}) {
  const t = useTranslations("agent.definitions");
  const tTools = useTranslations("agent.definitions.toolLabels");
  const common = useTranslations("system.common");
  const skills = useTranslations("agent.skills");
  const sandbox = useTranslations("agent.sandbox");
  const scenes = useTranslations("agent.settings.scenes");
  const debug = useTranslations("agent.models.debug");
  const action = useDialogFormAction(onClose);
  const metadata = useApiAction();
  const pending = action.pending || metadata.pending;

  const builtin = !!editing?.isBuiltin;
  const draftOnly = editing !== null && !editing.publishedVersion;
  const [editTab, setEditTab] = useState<"version" | "basics">("version");
  const intent = useRef<"draft" | "publish">("publish");
  const discard = useConfirmAction<string>();
  const source = editing?.draft ?? editing?.publishedVersion?.config;
  const {
    bindingSnapshots,
    modelName: _name,
    ...behavior
  } = source ?? { ...initial, bindingSnapshots: null, modelName: null };
  const defaults: Input = editing
    ? {
        ...behavior,
        name: editing.name,
        description: editing.description,
        slug: editing.slug,
        status: editing.status,
        allowedRoleIds: editing.allowedRoleIds,
      }
    : initial;
  const messages = {
    fallbackError: t("saveFailed"),
    successMessage: t("saved"),
    invalidateKeys: INVALIDATE_SCOPES.agentDefinitions,
  };

  const form = useAdminForm({
    defaultValues: { ...defaults, releaseNote: "" },
    onSubmit: async ({ value }) => {
      if (editing && editTab === "basics") {
        const { slug, name, status, description, allowedRoleIds } = value;
        const ok = await metadata.run(
          (api) =>
            api.PATCH("/api/agents/definitions/{slug}", {
              params: { path: { slug } },
              body: { name, status, description, allowedRoleIds },
            }),
          messages,
        );
        if (ok) onClose();
        return;
      }
      const { slug, ...body } = { ...value, mode: intent.current };
      if (editing)
        await action.run(
          (api) => api.PUT("/api/agents/definitions/{slug}", { params: { path: { slug } }, body }),
          messages,
        );
      else
        await action.run(
          (api) => api.POST("/api/agents/definitions", { body: { ...body, slug } }),
          messages,
        );
    },
  });
  const slug = useSelector(form.store, (state) => state.values.slug);
  const selected = useSelector(form.store, (state) => state.values.delegateAgentSlugs);
  const agents = options.agents.filter((candidate) => candidate.slug !== slug);
  // Keep stale selections removable without silently dropping a saved binding.
  const unavailable = selected.filter((id) => !agents.some((candidate) => candidate.slug === id));
  const config = useSelector(form.store, (state) => state.values.modelConfig);
  const languages = options.models.map((m) => ({ value: m.id, label: m.displayName || m.name }));
  const efforts = config ? options.reasoningEfforts[config.modelId] : undefined;
  const constrained =
    config?.api === "chat-completions" ? efforts?.chatCompletionsWithTools : undefined;
  const required = constrained !== undefined;
  const levels = constrained ?? (config ? efforts?.[config.api] : undefined);
  const makeEfforts = useEffortOptions();
  const effortOptions = makeEfforts(levels, required);
  const tools = [
    ...new Set([
      ...options.tools.filter((name) => builtin || name !== "reviewDepartmentAudit"),
      ...defaults.tools,
    ]),
  ];
  const toolLabel = (name: string) =>
    tTools.has(name as Parameters<typeof tTools>[0])
      ? tTools(name as Parameters<typeof tTools>[0])
      : name;
  function resources(key: "skills" | "knowledgeBases" | "mcpServers", ids: number[]) {
    const available = choices(options[key]);
    return [
      ...available,
      ...ids
        .filter((id) => !available.some((item) => item.value === id))
        .map((value) => ({
          value,
          label: t("unavailable", { slug: bindingSnapshots?.[key][value] ?? String(value) }),
        })),
    ];
  }
  const skillOptions = resources("skills", defaults.skillIds);
  const serverOptions = resources("mcpServers", defaults.mcpServerIds);
  const baseOptions = resources("knowledgeBases", defaults.knowledgeBaseIds);
  for (const id of config ? [config.modelId, ...(config.fallbackModelIds ?? [])] : []) {
    if (!languages.some((item) => item.value === id))
      languages.push({
        value: id,
        label: t("unavailable", { slug: bindingSnapshots?.models[id] ?? id }),
      });
  }
  const blocked = unavailable.length > 0 || (required && !config?.reasoningEffort);

  const hasDelegation = agents.length > 0 || unavailable.length > 0;
  const hasResourcesSection =
    tools.length > 0 ||
    defaults.codeModeEnabled ||
    defaults.departmentAuditSkill ||
    options.codeModeEnabled ||
    options.departmentAuditSkill ||
    baseOptions.length > 0 ||
    skillOptions.length > 0 ||
    serverOptions.length > 0;

  const isBasicsTab = Boolean(editing && editTab === "basics");
  const showBasics = !editing || isBasicsTab;
  const showVersion = !editing || !isBasicsTab;

  return (
    <form.AppForm>
      <form.Sheet
        title={t(editing ? "edit" : "create")}
        onClose={onClose}
        submitLabel={isBasicsTab ? common("save") : t("publish")}
        submitDisabled={(isBasicsTab ? false : blocked) || pending}
        footerAction={
          isBasicsTab ? undefined : (
            <>
              {editing?.draft && (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  disabled={pending}
                  onClick={() => discard.request(editing.slug)}
                >
                  {t("discard")}
                </Button>
              )}
              <Button
                variant="secondary"
                type="button"
                disabled={blocked || pending}
                size="sm"
                onClick={async () => {
                  intent.current = "draft";
                  try {
                    await form.handleSubmit();
                  } finally {
                    intent.current = "publish";
                  }
                }}
              >
                {t("saveDraft")}
              </Button>
            </>
          )
        }
      >
        {editing ? (
          <Tabs
            value={editTab}
            onValueChange={(next) => {
              if (next === "version" || next === "basics") setEditTab(next);
            }}
            className="mb-1"
          >
            <TabsList variant="line" className="w-full justify-start border-b px-0">
              <TabsTrigger value="version">{t("tabVersion")}</TabsTrigger>
              <TabsTrigger value="basics">{t("tabBasics")}</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : null}

        {showBasics ? (
          <div className="space-y-4">
            {!editing ? <h3 className="text-sm font-medium">{t("sectionBasic")}</h3> : null}
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <form.AppField
                name="name"
                validators={{ onChange: z.string().trim().min(1, t("invalidName")) }}
              >
                {(field) => (
                  <field.Text
                    label={t("name")}
                    placeholder={t("namePlaceholder")}
                    required
                    maxLength={128}
                    disabled={builtin}
                  />
                )}
              </form.AppField>
              {!builtin && (
                <form.AppField name="status">
                  {(field) => (
                    <field.Segmented
                      label={draftOnly ? t("firstPublishStatus") : common("status")}
                      fullWidth
                      items={[
                        { value: "active", label: skills("statusActive") },
                        { value: "disabled", label: skills("statusDisabled") },
                      ]}
                    />
                  )}
                </form.AppField>
              )}
            </div>
            <form.AppField
              name="slug"
              validators={{
                onChange: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, t("invalidSlug")),
              }}
            >
              {(field) => (
                <field.Text
                  label={t("slug")}
                  placeholder={t("slugPlaceholder")}
                  required
                  maxLength={64}
                  description={editing ? undefined : t("slugHelp")}
                  disabled={!!editing}
                />
              )}
            </form.AppField>
            <form.AppField name="description">
              {(field) => (
                <field.Text
                  label={t("description")}
                  placeholder={t("descriptionPlaceholder")}
                  maxLength={1024}
                />
              )}
            </form.AppField>
            {!builtin &&
              (options.roles.length > 0 ? (
                <form.AppField name="allowedRoleIds">
                  {(field) => (
                    <field.CheckboxGroup
                      label={t("roles")}
                      description={t("roleHint")}
                      items={choices(options.roles)}
                    />
                  )}
                </form.AppField>
              ) : (
                <div className="space-y-1">
                  <span className="text-sm font-medium">{t("roles")}</span>
                  <p className="text-xs text-muted-foreground">{t("roleHint")}</p>
                </div>
              ))}
            <p className="text-xs text-muted-foreground">
              {t(draftOnly ? "draftOnlyHint" : "immediate")}
            </p>
          </div>
        ) : null}

        {showVersion ? (
          <>
            <div className="space-y-4">
              {editing && draftOnly ? (
                <p className="text-xs text-muted-foreground">{t("draftOnlyHint")}</p>
              ) : null}
              <form.AppField name="systemPrompt">
                {(field) => (
                  <field.Textarea
                    label={t(builtin ? "extra" : "prompt")}
                    placeholder={t(builtin ? "extraPlaceholder" : "promptPlaceholder")}
                    rows={5}
                    maxLength={32768}
                  />
                )}
              </form.AppField>
            </div>

            <div className="space-y-4 border-t border-border/60 pt-5">
              <h3 className="text-sm font-medium">{t("sectionModel")}</h3>
              <form.AppField name="stopAfterWrite">
                {(field) => (
                  <field.Control
                    group
                    label={t("stopAfterWrite")}
                    description={t("stopAfterWriteHint")}
                  >
                    {(attrs) => (
                      <SegmentedControl
                        {...attrs}
                        fullWidth
                        value={
                          field.state.value === null
                            ? "inherit"
                            : field.state.value
                              ? "stop"
                              : "continue"
                        }
                        onValueChange={(next) => {
                          if (next === "inherit") field.handleChange(null);
                          else if (next === "stop") field.handleChange(true);
                          else if (next === "continue") field.handleChange(false);
                        }}
                      >
                        <SegmentedControlIndicator />
                        <SegmentedControlItem value="inherit">
                          {t("stopAfterWriteInherit")}
                        </SegmentedControlItem>
                        <SegmentedControlItem value="stop">
                          {t("stopAfterWriteOn")}
                        </SegmentedControlItem>
                        <SegmentedControlItem value="continue">
                          {t("stopAfterWriteOff")}
                        </SegmentedControlItem>
                      </SegmentedControl>
                    )}
                  </field.Control>
                )}
              </form.AppField>
              <form.AppField name="modelConfig">
                {(field) => (
                  <field.Select
                    label={t("model")}
                    value={config?.modelId ?? "global"}
                    items={[{ value: "global", label: t("global") }, ...languages]}
                    onValueChange={(modelId) => {
                      if (modelId === "global") {
                        field.handleChange(null);
                        return;
                      }
                      const nextModel = options.models.find((m) => m.id === modelId);
                      const api = resolveModelProtocol(nextModel?.provider ?? "", nextModel?.api);
                      field.handleChange({
                        modelId,
                        api,
                        reasoningEffort: null,
                        fallbackModelIds: (config?.fallbackModelIds ?? []).filter(
                          (id) => id !== modelId,
                        ),
                        attemptTimeoutMs: config?.attemptTimeoutMs ?? null,
                      });
                    }}
                  />
                )}
              </form.AppField>
              {config && (
                <>
                  {required && !levels?.length ? (
                    <Alert>
                      <HugeiconsIcon aria-hidden icon={AlertCircleIcon} />
                      <AlertDescription>{scenes("toolsRequireResponses")}</AlertDescription>
                    </Alert>
                  ) : null}
                  {effortOptions.length > 0 && (
                    <form.AppField name="modelConfig.reasoningEffort">
                      {(field) => (
                        <field.Select
                          label={debug("effort")}
                          required={required}
                          value={config.reasoningEffort ?? (required ? null : "default")}
                          items={effortOptions}
                          onValueChange={(value) =>
                            field.handleChange(value === "default" ? null : value)
                          }
                          placeholder={scenes("selectEffort")}
                        />
                      )}
                    </form.AppField>
                  )}
                  <ModelFallbackFields
                    form={form}
                    fields="modelConfig"
                    languages={languages}
                    canUpdate
                    disabled={pending}
                  />
                </>
              )}
            </div>

            {hasDelegation && (
              <div className="space-y-4 border-t border-border/60 pt-5">
                <h3 className="text-sm font-medium">{t("sectionAccess")}</h3>
                <form.AppField name="delegateAgentSlugs">
                  {(field) => (
                    <field.CheckboxGroup
                      label={t("delegates")}
                      description={t("delegateHint")}
                      items={[
                        ...agents.map((agent) => ({ value: agent.slug, label: agent.name })),
                        ...unavailable.map((value) => ({
                          value,
                          label: t("unavailable", { slug: value }),
                        })),
                      ]}
                    />
                  )}
                </form.AppField>
                <div className="grid items-start gap-4 sm:grid-cols-2">
                  <form.AppField
                    name="maxDelegationDepth"
                    validators={{ onChange: delegationDepth }}
                  >
                    {(field) => (
                      <field.Number
                        label={t("depth")}
                        placeholder="2"
                        required
                        min={1}
                        max={5}
                        step={1}
                      />
                    )}
                  </form.AppField>
                  <form.AppField
                    name="maxDelegationsPerRun"
                    validators={{ onChange: delegationsPerRun }}
                  >
                    {(field) => (
                      <field.Number
                        label={t("limit")}
                        placeholder="5"
                        required
                        min={1}
                        max={20}
                        step={1}
                      />
                    )}
                  </form.AppField>
                </div>
              </div>
            )}

            {hasResourcesSection && (
              <div className="space-y-4 border-t border-border/60 pt-5">
                <h3 className="text-sm font-medium">{t("sectionResources")}</h3>
                {tools.length > 0 && (
                  <form.AppField name="tools">
                    {(field) => (
                      <field.CheckboxGroup
                        label={t("tools")}
                        items={tools.map((value) => ({ value, label: toolLabel(value) }))}
                      />
                    )}
                  </form.AppField>
                )}
                {(options.codeModeEnabled || defaults.codeModeEnabled) && (
                  <form.AppField name="codeModeEnabled">
                    {(field) => (
                      <field.Switch
                        label={sandbox("codeMode")}
                        description={sandbox(options.sandboxEnabled ? "hint" : "off")}
                      />
                    )}
                  </form.AppField>
                )}
                {(options.departmentAuditSkill || defaults.departmentAuditSkill) && (
                  <form.AppField name="departmentAuditSkill">
                    {(field) => (
                      <field.Switch
                        label={t("departmentAuditSkill")}
                        description={t("departmentAuditSkillHint")}
                      />
                    )}
                  </form.AppField>
                )}
                {baseOptions.length > 0 && (
                  <form.AppField name="knowledgeBaseIds">
                    {(field) => (
                      <field.CheckboxGroup label={t("knowledgeBases")} items={baseOptions} />
                    )}
                  </form.AppField>
                )}
                {skillOptions.length > 0 && (
                  <form.AppField name="skillIds">
                    {(field) => <field.CheckboxGroup label={t("skills")} items={skillOptions} />}
                  </form.AppField>
                )}
                {serverOptions.length > 0 && (
                  <form.AppField name="mcpServerIds">
                    {(field) => <field.CheckboxGroup label={t("mcp")} items={serverOptions} />}
                  </form.AppField>
                )}
              </div>
            )}
            <form.AppField name="releaseNote">
              {(field) => <field.Text label={t("releaseNote")} maxLength={1024} />}
            </form.AppField>
          </>
        ) : null}
      </form.Sheet>
      <ConfirmActionDialog
        controller={discard}
        title={t("discard")}
        description={t("discardHint")}
        confirmText={t("confirmDiscard")}
        onConfirm={(slug, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/definitions/{slug}/draft", { params: { path: { slug } } }),
            { ...messages, onSuccess: onClose },
          )
        }
      />
    </form.AppForm>
  );
}
