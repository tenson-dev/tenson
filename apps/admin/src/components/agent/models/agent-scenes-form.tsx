import {
  AiAudioIcon,
  AiBrain01Icon,
  AlertCircleIcon,
  CheckmarkCircle01Icon,
  FolderLibraryIcon,
  Message01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { modelProtocols, validationMessage } from "@tenson/shared";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { Switch } from "@tenson/ui/components/switch";
import { cn } from "@tenson/ui/lib/utils";
import { type ReactNode, useId, useRef } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { useAdminForm } from "../../form/admin-form";
import { SettingsPanelSkeleton } from "../../system/settings-panel-skeleton";
import { useEffortOptions } from "./model-catalog";
import { ModelFallbackFields } from "./model-fallback-fields";
import { protocolLabels } from "./model-protocols";

type SceneSettings = ApiComponents["schemas"]["AgentSceneSettings"];
type Scenes = ApiComponents["schemas"]["AgentModelScenes"];
type OptionalScene = "memory" | "evaluation" | "knowledge";
type MemoryScene = NonNullable<Scenes["memory"]>;
type KnowledgeScene = NonNullable<Scenes["knowledge"]>;
type EvaluationScene = NonNullable<Scenes["evaluation"]>;

const sections = [
  { key: "chat", icon: Message01Icon },
  { key: "memory", icon: AiBrain01Icon },
  { key: "evaluation", icon: CheckmarkCircle01Icon },
] as const;
type LanguageScene = (typeof sections)[number]["key"];
const selection = {
  onChange: z.string().min(1, validationMessage("validation.agentModelSelectionRequired")),
};
const sampleError = validationMessage("validation.agentEvaluationSamplePercent");
const initialLanguage: Scenes["chat"] = { modelId: "", api: "responses", reasoningEffort: null };
const initialMemory: MemoryScene = { ...initialLanguage, embeddingModelId: "" };
const initialKnowledge: KnowledgeScene = { embeddingModelId: "", rerankModelId: null };
const initialEvaluation: EvaluationScene = { ...initialLanguage, samplePercent: 10 };
const initialScenes: Scenes = {
  chat: initialLanguage,
  memory: null,
  knowledge: null,
  evaluation: null,
  attachmentTranscriptionModelId: null,
};

export function AgentScenesForm({ canUpdate }: { canUpdate: boolean }) {
  const t = useTranslations("agent.settings.scenes");
  const query = $api.useQuery("get", "/api/agents/settings/scenes");
  return (
    <>
      {query.isError ? (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
      ) : null}
      {query.isPending ? (
        <SettingsPanelSkeleton label={t("loading")} rows={5} variant="cards" />
      ) : null}
      {query.data ? <ScenesForm catalog={query.data} canUpdate={canUpdate} /> : null}
    </>
  );
}

function ScenesForm({ catalog, canUpdate }: { catalog: SceneSettings; canUpdate: boolean }) {
  const t = useTranslations("agent.settings.scenes");
  const debug = useTranslations("agent.models.debug");
  const common = useTranslations("system.common");
  const settingsLabels = useTranslations("system.settings");
  const save = useApiAction();
  const disabled = !canUpdate || save.pending;
  const heading = useId();
  const memoryDraft = useRef<MemoryScene>(catalog.scenes?.memory ?? initialMemory);
  const knowledgeDraft = useRef(catalog.scenes?.knowledge ?? initialKnowledge);
  const evaluationDraft = useRef<EvaluationScene>(catalog.scenes?.evaluation ?? initialEvaluation);
  function choices(type: SceneSettings["models"][number]["type"]) {
    return catalog.models
      .filter((model) => model.type === type)
      .map((model) => ({
        value: model.id,
        label: (model.displayName || model.name) + " · " + model.connectionName,
      }));
  }
  const languages = choices("llm");
  function protocolsFor(id?: string) {
    const provider = catalog.models.find((item) => item.id === id)?.provider;
    return modelProtocols(provider ?? "").map((value) => ({ value, label: protocolLabels[value] }));
  }
  const embeddings = choices("embedding");
  const rerankers = choices("rerank");
  const transcribers = choices("asr");
  const missing = !languages.length;
  const effortOptions = useEffortOptions();
  function effortSettings(key: LanguageScene, config: Scenes["chat"] | null) {
    if (!config) return { levels: undefined, required: false };
    const { modelId, api } = config;
    const supported = catalog.reasoningEfforts[modelId];
    const toolLevels =
      key === "chat" && api === "chat-completions"
        ? supported?.chatCompletionsWithTools
        : undefined;
    return { levels: toolLevels ?? supported?.[api], required: toolLevels !== undefined };
  }
  const form = useAdminForm({
    defaultValues: catalog.scenes ?? initialScenes,
    onSubmit: async ({ value, formApi }) => {
      await save.run((api) => api.PUT("/api/agents/settings/scenes", { body: value }), {
        fallbackError: t("failed"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.agentModels,
        onSuccess: () => formApi.reset(value),
      });
    },
  });
  const values = useSelector(form.store, (state) => state.values);
  const dirty = useSelector(form.store, (state) => state.isDirty);
  const chat = effortSettings("chat", values.chat);
  const needsEffort = chat.required && !values.chat.reasoningEffort;
  const missingEmbedding =
    (values.memory !== null || values.knowledge !== null) && !embeddings.length;
  const blocked = disabled || missing || missingEmbedding || needsEffort;
  function clearUnsupportedEffort(key: LanguageScene) {
    const current = form.state.values[key];
    if (!current) return;
    const { levels } = effortSettings(key, current);
    if (current.reasoningEffort && !levels?.includes(current.reasoningEffort)) {
      form.setFieldValue(`${key}.reasoningEffort`, null);
    }
  }
  function sectionHeading(
    key: LanguageScene | "knowledge" | "attachmentTranscription",
    icon: typeof AiAudioIcon,
    muted = false,
  ) {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg border",
            muted ? "bg-background/70 text-muted-foreground" : "bg-muted/50 text-foreground",
          )}
        >
          <HugeiconsIcon aria-hidden icon={icon} className="size-4" />
        </span>
        <div className="flex min-w-0 items-center gap-2">
          <h4
            id={heading + key}
            className={cn(
              "truncate text-sm font-semibold",
              muted ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {t(key)}
          </h4>
          {key === "chat" ? <Badge variant="secondary">{t("required")}</Badge> : null}
        </div>
      </div>
    );
  }
  function toggleOptional(key: OptionalScene, enabled: boolean) {
    if (key === "memory") {
      if (values.memory) memoryDraft.current = values.memory;
      form.setFieldValue("memory", enabled ? memoryDraft.current : null);
    } else if (key === "knowledge") {
      if (values.knowledge) knowledgeDraft.current = values.knowledge;
      form.setFieldValue("knowledge", enabled ? knowledgeDraft.current : null);
    } else {
      if (values.evaluation) evaluationDraft.current = values.evaluation;
      form.setFieldValue("evaluation", enabled ? evaluationDraft.current : null);
    }
  }

  function renderOptionalSection(
    key: OptionalScene,
    icon: typeof AiAudioIcon,
    toggleLabel: string,
    children: ReactNode,
  ) {
    const enabled = values[key] !== null;
    return (
      <section
        key={key}
        aria-labelledby={heading + key}
        className={cn(
          "overflow-hidden rounded-xl border transition-colors",
          enabled ? "bg-card shadow-2xs" : "border-dashed bg-muted/20",
        )}
      >
        <div
          className={cn(
            "flex items-center justify-between gap-3 px-5 py-3.5",
            enabled && "border-b",
          )}
        >
          {sectionHeading(key, icon, !enabled)}
          <Switch
            id={`${heading}-${key}-toggle`}
            disabled={disabled}
            checked={enabled}
            aria-label={toggleLabel}
            onCheckedChange={(checked) => toggleOptional(key, checked)}
          />
        </div>
        {enabled ? (
          <div className="space-y-4 p-5">{children}</div>
        ) : (
          <p className="px-5 pb-4 text-xs leading-relaxed text-muted-foreground">
            {t(`${key}DisabledHint`)}
          </p>
        )}
      </section>
    );
  }

  function renderKnowledgeSection() {
    return renderOptionalSection(
      "knowledge",
      FolderLibraryIcon,
      t("enableKnowledge"),
      <>
        {!embeddings.length && (
          <Alert>
            <HugeiconsIcon aria-hidden icon={AlertCircleIcon} />
            <AlertDescription>{t("missingEmbedding")}</AlertDescription>
          </Alert>
        )}
        <form.AppField name="knowledge.embeddingModelId" validators={selection}>
          {(field) => (
            <field.Select
              required
              label={t("embedding")}
              items={embeddings}
              disabled={disabled || !embeddings.length}
              value={field.state.value || null}
              placeholder={t("select")}
              description={t("knowledgeReindex")}
              descriptionClassName="text-xs"
            />
          )}
        </form.AppField>
        <form.AppField name="knowledge.rerankModelId">
          {(field) => (
            <field.Select
              label={t("rerank")}
              items={[{ value: "off", label: t("off") }, ...rerankers]}
              value={field.state.value ?? "off"}
              onValueChange={(value) => field.handleChange(value === "off" ? null : value)}
              disabled={disabled || (!rerankers.length && field.state.value === null)}
            />
          )}
        </form.AppField>
      </>,
    );
  }

  function renderLanguageSection(key: LanguageScene, icon: typeof AiAudioIcon) {
    const sectionValue = values[key];
    const isEnabled = sectionValue !== null;
    const { levels, required } = key === "chat" ? chat : effortSettings(key, sectionValue);
    const efforts = effortOptions(levels, required);
    const syncEffort = () => clearUnsupportedEffort(key);
    const protocols = protocolsFor(sectionValue?.modelId);
    function syncModel() {
      const current = form.state.values[key];
      if (!current) return;
      const allowed = protocolsFor(current.modelId);
      if (!allowed.some((item) => item.value === current.api)) {
        form.setFieldValue(`${key}.api`, allowed[0]!.value);
      }
      if (current.fallbackModelIds?.includes(current.modelId)) {
        form.setFieldValue(
          `${key}.fallbackModelIds`,
          current.fallbackModelIds.filter((id) => id !== current.modelId),
        );
      }
      syncEffort();
    }
    const primaryFields = isEnabled ? (
      <div className="space-y-4">
        {key === "memory" && !embeddings.length ? (
          <Alert>
            <HugeiconsIcon aria-hidden icon={AlertCircleIcon} />
            <AlertDescription>{t("missingEmbedding")}</AlertDescription>
          </Alert>
        ) : null}
        <form.AppField
          name={`${key}.modelId`}
          validators={selection}
          listeners={{
            onMount: canUpdate ? syncEffort : undefined,
            onChange: syncModel,
          }}
        >
          {(field) => (
            <field.Select
              required
              label={t("language")}
              items={languages}
              disabled={disabled || missing}
              placeholder={t("select")}
              value={(field.state.value as string | undefined) || null}
            />
          )}
        </form.AppField>
        <div className={efforts.length ? "grid items-start gap-3 sm:grid-cols-2" : undefined}>
          <form.AppField name={`${key}.api`} listeners={{ onChange: syncEffort }}>
            {(field) => (
              <field.Select
                disabled={disabled || protocols.length === 1 || !sectionValue.modelId}
                label={t("api")}
                items={protocols}
                description={required && !efforts.length ? t("toolsRequireResponses") : undefined}
              />
            )}
          </form.AppField>
          {efforts.length ? (
            <form.AppField name={`${key}.reasoningEffort`}>
              {(field) => (
                <field.Select
                  disabled={disabled}
                  label={debug("effort")}
                  items={efforts}
                  required={required}
                  placeholder={required ? t("selectEffort") : undefined}
                  description={required ? t("toolsEffort") : undefined}
                  value={
                    required
                      ? (field.state.value as string | null)
                      : ((field.state.value as string | null) ?? "default")
                  }
                  onValueChange={(value) => {
                    const next =
                      value === "default"
                        ? null
                        : (levels?.find((level) => level === value) ?? null);
                    field.handleChange(next);
                  }}
                />
              )}
            </form.AppField>
          ) : null}
        </div>
        {key === "memory" ? (
          <form.AppField name="memory.embeddingModelId" validators={selection}>
            {(field) => (
              <field.Select
                required
                label={t("embedding")}
                items={embeddings}
                disabled={disabled || !embeddings.length}
                value={(field.state.value as string | undefined) || null}
                placeholder={t("select")}
                descriptionClassName="text-xs"
                description={
                  catalog.scenes?.memory &&
                  field.state.value !== catalog.scenes.memory.embeddingModelId
                    ? t("reembed")
                    : undefined
                }
              />
            )}
          </form.AppField>
        ) : null}
        {key === "evaluation" ? (
          <form.AppField
            name="evaluation.samplePercent"
            validators={{
              onChange: z.int(sampleError).min(0, sampleError).max(100, sampleError),
            }}
          >
            {(field) => (
              <field.Number
                disabled={disabled}
                label={t("samplePercent")}
                description={t("sampleHint")}
                required
                min={0}
                max={100}
                step={1}
              />
            )}
          </form.AppField>
        ) : null}
      </div>
    ) : null;

    const resilienceBlock = isEnabled ? (
      <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3.5">
        <p className="text-xs font-medium text-muted-foreground">{t("resilience")}</p>
        <ModelFallbackFields
          form={form}
          fields={key}
          languages={languages}
          canUpdate={canUpdate}
          disabled={disabled}
        />
      </div>
    ) : null;

    if (key !== "chat") {
      return renderOptionalSection(
        key,
        icon,
        key === "memory" ? t("enableMemory") : t("enableEvaluation"),
        <>
          {primaryFields}
          {resilienceBlock}
        </>,
      );
    }
    return (
      <section
        aria-labelledby={heading + key}
        className="overflow-hidden rounded-xl border bg-card shadow-2xs"
      >
        <div className="flex items-center justify-between gap-3 border-b px-5 py-3.5">
          {sectionHeading(key, icon)}
        </div>
        <div className="grid items-start gap-5 p-5 2xl:grid-cols-2">
          {primaryFields}
          {resilienceBlock}
        </div>
      </section>
    );
  }

  const chatSection = sections[0];
  const optionalLanguageSections = sections.slice(1);

  return (
    <form.AppForm>
      <form.Form
        className="max-w-3xl space-y-6 2xl:max-w-5xl"
        blocked={blocked}
        protectUnsaved={canUpdate}
      >
        <div className="space-y-1 border-b pb-4">
          <h2 className="text-base font-semibold tracking-tight text-foreground">{t("title")}</h2>
          <p className="text-sm text-muted-foreground">
            {canUpdate ? t("description") : t("readOnly")}
          </p>
        </div>
        {missing ? (
          <Alert>
            <HugeiconsIcon aria-hidden icon={AlertCircleIcon} />
            <AlertDescription>{t("missing")}</AlertDescription>
          </Alert>
        ) : null}
        <div className="space-y-3">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground">
            {t("coreSection")}
          </h3>
          {renderLanguageSection(chatSection.key, chatSection.icon)}
        </div>
        <div className="space-y-3">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground">
            {t("optionalSection")}
          </h3>
          <div className="grid items-start gap-4 2xl:grid-cols-2">
            {optionalLanguageSections.map(({ key, icon }) => renderLanguageSection(key, icon))}
            {renderKnowledgeSection()}
            <section
              aria-labelledby={heading + "attachmentTranscription"}
              className="overflow-hidden rounded-xl border bg-card shadow-2xs"
            >
              <div className="flex items-center justify-between gap-3 border-b px-5 py-3.5">
                {sectionHeading("attachmentTranscription", AiAudioIcon)}
              </div>
              <div className="p-5">
                <form.AppField name="attachmentTranscriptionModelId">
                  {(field) => (
                    <field.Select
                      label={t("speechModel")}
                      items={[{ value: "off", label: t("off") }, ...transcribers]}
                      value={field.state.value ?? "off"}
                      onValueChange={(value) => field.handleChange(value === "off" ? null : value)}
                      disabled={disabled || (!transcribers.length && field.state.value === null)}
                      description={
                        transcribers.length ? t("transcriptionHint") : t("missingSpeechModel")
                      }
                      descriptionClassName="text-xs"
                    />
                  )}
                </form.AppField>
              </div>
            </section>
          </div>
        </div>
        {canUpdate ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-5 py-3.5 shadow-2xs">
            <div>
              {dirty ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
                  {settingsLabels("unsavedChanges")}
                </span>
              ) : null}
            </div>
            <Button type="submit" disabled={blocked}>
              {common("save")}
            </Button>
          </div>
        ) : null}
      </form.Form>
    </form.AppForm>
  );
}
