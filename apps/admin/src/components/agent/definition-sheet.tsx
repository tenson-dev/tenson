import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { delegationDepth, delegationsPerRun, modelProtocols } from "@tenson/shared";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { useAdminForm, useDialogFormAction } from "../admin-form";
import { useEffortOptions } from "./model-catalog";
import { ModelFallbackFields } from "./model-fallback-fields";
import { protocolLabels } from "./model-protocols";

export type Definition = ApiComponents["schemas"]["AgentDefinition"];
type Options = ApiComponents["schemas"]["AgentDefinitionOptions"];
type Input = Omit<Definition, "isBuiltin">;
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
  const common = useTranslations("system.common");
  const skills = useTranslations("agent.skills");
  const sandbox = useTranslations("agent.sandbox");
  const scenes = useTranslations("agent.settings.scenes");
  const debug = useTranslations("agent.models.debug");
  const action = useDialogFormAction(onClose);

  const { isBuiltin: builtin, ...defaults } = editing ?? { ...initial, isBuiltin: false };
  const form = useAdminForm({
    defaultValues: defaults,
    onSubmit: async ({ value }) => {
      const { slug, ...body } = value;
      const messages = {
        fallbackError: t("saveFailed"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.agentDefinitions,
      };
      if (editing)
        await action.run(
          (api) => api.PUT("/api/agents/definitions/{slug}", { params: { path: { slug } }, body }),
          messages,
        );
      else
        await action.run((api) => api.POST("/api/agents/definitions", { body: value }), messages);
    },
  });
  const slug = useSelector(form.store, (state) => state.values.slug);
  const selected = useSelector(form.store, (state) => state.values.delegateAgentSlugs);
  const agents = options.agents.filter((candidate) => candidate.slug !== slug);
  // Keep stale selections removable without silently dropping a saved binding.
  const unavailable = selected.filter((id) => !agents.some((candidate) => candidate.slug === id));
  const config = useSelector(form.store, (state) => state.values.modelConfig);
  const languages = options.models.map((m) => ({ value: m.id, label: m.displayName || m.name }));
  const selectedModel = config ? options.models.find((m) => m.id === config.modelId) : undefined;
  const protocols = modelProtocols(selectedModel?.provider ?? "").map((value) => ({
    value,
    label: protocolLabels[value],
  }));
  const efforts = config ? options.reasoningEfforts[config.modelId] : undefined;
  const constrained =
    config?.api === "chat-completions" ? efforts?.chatCompletionsWithTools : undefined;
  const required = constrained !== undefined;
  const levels = constrained ?? (config ? efforts?.[config.api] : undefined);
  const makeEfforts = useEffortOptions();
  const effortOptions = makeEfforts(levels, required);
  const tools = options.tools.filter((name) => builtin || name !== "reviewDepartmentAudit");
  const hasDelegation = agents.length > 0 || unavailable.length > 0;
  const hasAccessSection = !builtin || hasDelegation;
  const hasResourcesSection =
    tools.length > 0 ||
    options.codeModeEnabled ||
    options.departmentAuditSkill ||
    options.knowledgeBases.length > 0 ||
    options.skills.length > 0 ||
    options.mcpServers.length > 0;
  return (
    <form.AppForm>
      <form.Sheet
        title={t(editing ? "edit" : "create")}
        onClose={onClose}
        submitLabel={common("save")}
        submitDisabled={unavailable.length > 0 || (required && !config?.reasoningEffort)}
      >
        <div className="space-y-4">
          <h3 className="text-sm font-medium">{t("sectionBasic")}</h3>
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
                    label={common("status")}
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
                  const nextProvider = options.models.find((m) => m.id === modelId)?.provider ?? "";
                  const api = modelProtocols(nextProvider)[0]!;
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
              <div className="grid items-start gap-4 sm:grid-cols-2">
                <form.AppField name="modelConfig.api">
                  {(field) => (
                    <field.Select
                      label={scenes("api")}
                      disabled={protocols.length === 1}
                      items={protocols}
                      onValueChange={(api) =>
                        form.setFieldValue("modelConfig", { ...config, api, reasoningEffort: null })
                      }
                      description={
                        required && !levels?.length ? scenes("toolsRequireResponses") : undefined
                      }
                    />
                  )}
                </form.AppField>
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
              </div>
              <ModelFallbackFields
                form={form}
                fields="modelConfig"
                languages={languages}
                canUpdate
                disabled={action.pending}
              />
            </>
          )}
        </div>

        {hasAccessSection && (
          <div className="space-y-4 border-t border-border/60 pt-5">
            <h3 className="text-sm font-medium">{t("sectionAccess")}</h3>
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
            {hasDelegation && (
              <>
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
              </>
            )}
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
                    items={tools.map((value) => ({ value, label: value }))}
                  />
                )}
              </form.AppField>
            )}
            {options.codeModeEnabled && (
              <form.AppField name="codeModeEnabled">
                {(field) => (
                  <field.Switch
                    label={sandbox("codeMode")}
                    description={sandbox(options.sandboxEnabled ? "hint" : "off")}
                  />
                )}
              </form.AppField>
            )}
            {options.departmentAuditSkill && (
              <form.AppField name="departmentAuditSkill">
                {(field) => (
                  <field.Switch
                    label={t("departmentAuditSkill")}
                    description={t("departmentAuditSkillHint")}
                  />
                )}
              </form.AppField>
            )}
            {options.knowledgeBases.length > 0 && (
              <form.AppField name="knowledgeBaseIds">
                {(field) => (
                  <field.CheckboxGroup
                    label={t("knowledgeBases")}
                    items={choices(options.knowledgeBases)}
                  />
                )}
              </form.AppField>
            )}
            {options.skills.length > 0 && (
              <form.AppField name="skillIds">
                {(field) => (
                  <field.CheckboxGroup label={t("skills")} items={choices(options.skills)} />
                )}
              </form.AppField>
            )}
            {options.mcpServers.length > 0 && (
              <form.AppField name="mcpServerIds">
                {(field) => (
                  <field.CheckboxGroup label={t("mcp")} items={choices(options.mcpServers)} />
                )}
              </form.AppField>
            )}
          </div>
        )}
      </form.Sheet>
    </form.AppForm>
  );
}
