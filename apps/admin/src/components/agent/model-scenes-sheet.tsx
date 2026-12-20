import {
  AiAudioIcon,
  AiBrain01Icon,
  AlertCircleIcon,
  CheckmarkCircle01Icon,
  Message01Icon,
  SlidersHorizontalIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import { validationMessage } from "@tenson/shared";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Switch } from "@tenson/ui/components/switch";
import { useId, useRef } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { useAdminForm, useDialogFormAction } from "../admin-form";
import { type ModelCatalog, useEffortOptions } from "./model-catalog";

type Scenes = NonNullable<ModelCatalog["scenes"]>;
type MemoryScene = NonNullable<Scenes["memory"]>;
type EvaluationScene = NonNullable<Scenes["evaluation"]>;

const sections = [
  { key: "chat", icon: Message01Icon },
  { key: "memory", icon: AiBrain01Icon },
  { key: "evaluation", icon: CheckmarkCircle01Icon },
] as const;
type LanguageScene = (typeof sections)[number]["key"];
const protocols = [
  { value: "responses", label: "Responses" },
  { value: "chat-completions", label: "Chat Completions" },
] satisfies { value: Scenes["chat"]["api"]; label: string }[];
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

export function ModelScenesSheet({
  catalog,
  onClose,
}: {
  catalog: ModelCatalog;
  onClose: () => void;
}) {
  const t = useTranslations("agent.models.scenes");
  const debug = useTranslations("agent.models.debug");
  const common = useTranslations("system.common");
  const save = useDialogFormAction(onClose);
  const heading = useId();
  const memoryDraft = useRef<MemoryScene>(catalog.scenes?.memory ?? initialMemory);
  const evaluationDraft = useRef<EvaluationScene>(catalog.scenes?.evaluation ?? initialEvaluation);
  const eligible = new Set(catalog.sceneModelIds);
  const services = new Map(catalog.connections.map((c) => [c.id, c.name]));
  function choices(type: "llm" | "embedding" | "asr") {
    return catalog.items
      .filter((model) => model.type === type && eligible.has(model.id))
      .map((model) => ({
        value: model.id,
        label: (model.displayName || model.name) + " · " + services.get(model.connectionId),
      }));
  }
  const languages = choices("llm");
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
    onSubmit: async ({ value }) => {
      await save.run((api) => api.PUT("/api/agents/models/scenes", { body: value }), {
        fallbackError: t("failed"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.agentModels,
      });
    },
  });
  const values = useSelector(form.store, (state) => state.values);
  const chat = effortSettings("chat", values.chat);
  const needsEffort = chat.required && !values.chat.reasoningEffort;
  const missingEmbedding = values.memory !== null && !embeddings.length;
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
      <form.Sheet
        title={
          <span className="flex items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted">
              <HugeiconsIcon aria-hidden icon={SlidersHorizontalIcon} className="size-4" />
            </span>
            {t("title")}
          </span>
        }
        onClose={onClose}
        submitLabel={common("save")}
        submitDisabled={missing || missingEmbedding || needsEffort}
      >
        {missing ? (
          <Alert>
            <HugeiconsIcon aria-hidden icon={AlertCircleIcon} />
            <AlertDescription>{t("missing")}</AlertDescription>
          </Alert>
        ) : (
          <p className="text-xs leading-relaxed text-muted-foreground">{t("description")}</p>
        )}
        {sections.map(({ key, icon }) => {
          const sectionValue = values[key];
          const isOptional = key === "memory" || key === "evaluation";
          const isEnabled = sectionValue !== null;
          const { levels, required } = key === "chat" ? chat : effortSettings(key, sectionValue);
          const efforts = effortOptions(levels, required);
          const syncEffort = () => clearUnsupportedEffort(key);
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
                    listeners={{ onMount: syncEffort, onChange: syncEffort }}
                  >
                    {(field) => (
                      <field.Select
                        required
                        label={t("language")}
                        items={languages}
                        disabled={!languages.length}
                        placeholder={t("select")}
                        value={(field.state.value as string | undefined) || null}
                      />
                    )}
                  </form.AppField>
                  <div
                    className={efforts.length ? "grid items-start gap-3 sm:grid-cols-2" : undefined}
                  >
                    <form.AppField name={`${key}.api`} listeners={{ onChange: syncEffort }}>
                      {(field) => (
                        <field.Select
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
                  {key === "evaluation" ? (
                    <form.AppField
                      name="evaluation.samplePercent"
                      validators={{
                        onChange: z.int(sampleError).min(0, sampleError).max(100, sampleError),
                      }}
                    >
                      {(field) => (
                        <field.Number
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
                            disabled={!embeddings.length}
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
                disabled={!transcribers.length && field.state.value === null}
                description={transcribers.length ? t("transcriptionHint") : t("missingSpeechModel")}
                descriptionClassName="text-xs"
              />
            )}
          </form.AppField>
        </section>
      </form.Sheet>
    </form.AppForm>
  );
}
