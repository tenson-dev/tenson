import {
  ArrowUp01Icon,
  ArrowDown01Icon,
  Cancel01Icon,
  AiAudioIcon,
  AiBrain01Icon,
  AlertCircleIcon,
  CheckmarkCircle01Icon,
  Message01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { modelProtocols, validationMessage } from "@tenson/shared";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import { Switch } from "@tenson/ui/components/switch";
import { useId, useRef } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { useAdminForm } from "../admin-form";
import { QueryErrorAlert } from "../query-error-alert";
import { useEffortOptions } from "./model-catalog";
import { protocolLabels } from "./model-protocols";

type SceneSettings = ApiComponents["schemas"]["AgentSceneSettings"];
type Scenes = ApiComponents["schemas"]["AgentModelScenes"];
type MemoryScene = NonNullable<Scenes["memory"]>;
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
const initialEvaluation: EvaluationScene = { ...initialLanguage, samplePercent: 10 };
const initialScenes: Scenes = {
  chat: initialLanguage,
  memory: null,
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
        <output className="block text-sm text-muted-foreground">{t("loading")}</output>
      ) : null}
      {query.data ? <ScenesForm catalog={query.data} canUpdate={canUpdate} /> : null}
    </>
  );
}

function ScenesForm({ catalog, canUpdate }: { catalog: SceneSettings; canUpdate: boolean }) {
  const t = useTranslations("agent.settings.scenes");
  const debug = useTranslations("agent.models.debug");
  const common = useTranslations("system.common");
  const save = useApiAction();
  const disabled = !canUpdate || save.pending;
  const heading = useId();
  const memoryDraft = useRef<MemoryScene>(catalog.scenes?.memory ?? initialMemory);
  const evaluationDraft = useRef<EvaluationScene>(catalog.scenes?.evaluation ?? initialEvaluation);
  function choices(type: "llm" | "embedding" | "asr") {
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
  const chat = effortSettings("chat", values.chat);
  const needsEffort = chat.required && !values.chat.reasoningEffort;
  const missingEmbedding = values.memory !== null && !embeddings.length;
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
    key: LanguageScene | "attachmentTranscription",
    icon: typeof AiAudioIcon,
  ) {
    return (
      <h3 id={heading + key} className="flex items-center gap-2 text-sm font-semibold">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground ring-1 ring-border/70">
          <HugeiconsIcon aria-hidden icon={icon} className="size-3.5" />
        </span>
        {t(key)}
      </h3>
    );
  }
  function toggleOptional(key: "memory" | "evaluation", enabled: boolean) {
    if (key === "memory") {
      if (!enabled) {
        if (form.state.values.memory) memoryDraft.current = form.state.values.memory;
        form.setFieldValue("memory", null);
      } else {
        form.setFieldValue("memory", memoryDraft.current);
      }
      return;
    }
    if (!enabled) {
      if (form.state.values.evaluation) evaluationDraft.current = form.state.values.evaluation;
      form.setFieldValue("evaluation", null);
    } else {
      form.setFieldValue("evaluation", evaluationDraft.current);
    }
  }
  return (
    <form.AppForm>
      <form.Form className="max-w-6xl space-y-5" blocked={blocked} protectUnsaved={canUpdate}>
        {missing ? (
          <Alert>
            <HugeiconsIcon aria-hidden icon={AlertCircleIcon} />
            <AlertDescription>{t("missing")}</AlertDescription>
          </Alert>
        ) : (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {canUpdate ? t("description") : t("readOnly")}
          </p>
        )}
        <div className="grid gap-4 xl:grid-cols-2">
          {sections.map(({ key, icon }) => {
            const sectionValue = values[key];
            const isOptional = key === "memory" || key === "evaluation";
            const isEnabled = sectionValue !== null;
            const { levels, required } = key === "chat" ? chat : effortSettings(key, sectionValue);
            const efforts = effortOptions(levels, required);
            const syncEffort = () => clearUnsupportedEffort(key);
            const protocols = protocolsFor(sectionValue?.modelId);
            const fallbackIds = sectionValue?.fallbackModelIds ?? [];
            const available = languages.filter(
              (item) => item.value !== sectionValue?.modelId && !fallbackIds.includes(item.value),
            );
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
            return (
              <section
                key={key}
                aria-labelledby={heading + key}
                className="space-y-3 rounded-xl border bg-muted/20 p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  {sectionHeading(key, icon)}
                  {isOptional ? (
                    <Switch
                      id={`${heading}-${key}-toggle`}
                      disabled={disabled}
                      checked={isEnabled}
                      aria-label={key === "memory" ? t("enableMemory") : t("enableEvaluation")}
                      onCheckedChange={(checked) => toggleOptional(key, checked)}
                    />
                  ) : null}
                </div>
                {!isEnabled ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {key === "memory" ? t("memoryDisabledHint") : t("evaluationDisabledHint")}
                  </p>
                ) : (
                  <>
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
                    <div
                      className={
                        efforts.length ? "grid items-start gap-3 sm:grid-cols-2" : undefined
                      }
                    >
                      <form.AppField name={`${key}.api`} listeners={{ onChange: syncEffort }}>
                        {(field) => (
                          <field.Select
                            disabled={disabled || protocols.length === 1 || !sectionValue.modelId}
                            label={t("api")}
                            items={protocols}
                            description={
                              required && !efforts.length ? t("toolsRequireResponses") : undefined
                            }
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
                    <form.AppField name={`${key}.fallbackModelIds`}>
                      {(field) => (
                        <>
                          <field.Select
                            label={t("fallbacks")}
                            items={available}
                            disabled={disabled || !sectionValue.modelId || !available.length}
                            placeholder={t("addFallback")}
                            value={null}
                            onValueChange={(id) => field.handleChange([...fallbackIds, id])}
                          />
                          {fallbackIds.length > 0 ? (
                            <ol className="space-y-1">
                              {fallbackIds.map((id, index) => {
                                const label = languages.find((item) => item.value === id)!.label;
                                function move(to: number) {
                                  const ids = fallbackIds.toSpliced(index, 1);
                                  ids.splice(to, 0, id);
                                  field.handleChange(ids);
                                }
                                return (
                                  <li key={id} className="flex items-center gap-1 text-sm">
                                    <span className="min-w-0 flex-1 truncate" title={label}>
                                      {index + 1}. {label}
                                    </span>
                                    {canUpdate ? (
                                      <>
                                        {[
                                          {
                                            name: t("moveUp", { model: label }),
                                            icon: ArrowUp01Icon,
                                            blocked: index === 0,
                                            action: () => move(index - 1),
                                          },
                                          {
                                            name: t("moveDown", { model: label }),
                                            icon: ArrowDown01Icon,
                                            blocked: index === fallbackIds.length - 1,
                                            action: () => move(index + 1),
                                          },
                                          {
                                            name: t("removeFallback", { model: label }),
                                            icon: Cancel01Icon,
                                            blocked: false,
                                            action: () =>
                                              field.handleChange(fallbackIds.toSpliced(index, 1)),
                                          },
                                        ].map(({ name, icon, blocked, action }) => (
                                          <Button
                                            key={name}
                                            aria-label={name}
                                            title={name}
                                            disabled={disabled || blocked}
                                            type="button"
                                            size="icon-sm"
                                            variant="ghost"
                                            onClick={action}
                                          >
                                            <HugeiconsIcon aria-hidden icon={icon} />
                                          </Button>
                                        ))}
                                      </>
                                    ) : null}
                                  </li>
                                );
                              })}
                            </ol>
                          ) : null}
                        </>
                      )}
                    </form.AppField>
                    <form.AppField name={`${key}.attemptTimeoutMs`}>
                      {(field) => (
                        <field.Number
                          label={t("timeout")}
                          placeholder={t("noTimeout")}
                          min={1}
                          max={2147483647}
                          step={1}
                          disabled={disabled}
                        />
                      )}
                    </form.AppField>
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
                    {key === "memory" ? (
                      <div className="border-t border-border/60 pt-3">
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
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            );
          })}
          <section
            aria-labelledby={heading + "attachmentTranscription"}
            className="space-y-3 rounded-xl border bg-muted/20 p-4"
          >
            {sectionHeading("attachmentTranscription", AiAudioIcon)}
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
          </section>
        </div>
        {canUpdate ? (
          <Button type="submit" disabled={blocked}>
            {common("save")}
          </Button>
        ) : null}
      </form.Form>
    </form.AppForm>
  );
}
