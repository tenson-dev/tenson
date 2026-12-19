import {
  AiBrain01Icon,
  AlertCircleIcon,
  CheckmarkCircle01Icon,
  Message01Icon,
  SlidersHorizontalIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import { validationMessage } from "@workspace/shared";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { useId } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { useAdminForm, useDialogFormAction } from "../admin-form";
import { type ModelCatalog, useEffortOptions } from "./model-catalog";

type Scenes = NonNullable<ModelCatalog["scenes"]>;

const sections = [
  { key: "chat", icon: Message01Icon },
  { key: "memory", icon: AiBrain01Icon },
  { key: "evaluation", icon: CheckmarkCircle01Icon },
] as const;
const protocols = [
  { value: "responses", label: "Responses" },
  { value: "chat-completions", label: "Chat Completions" },
] satisfies { value: Scenes["chat"]["api"]; label: string }[];
const selection = {
  onChange: z.string().min(1, validationMessage("validation.agentModelSelectionRequired")),
};
const initialLanguage: Scenes["chat"] = { modelId: "", api: "responses", reasoningEffort: null };
const initialScenes: Scenes = {
  chat: initialLanguage,
  memory: { ...initialLanguage, embeddingModelId: "" },
  evaluation: initialLanguage,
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
  const eligible = new Set(catalog.sceneModelIds);
  const services = new Map(catalog.connections.map((c) => [c.id, c.name]));
  function choices(type: "chat" | "embedding") {
    return catalog.items
      .filter((model) => model.type === type && eligible.has(model.id))
      .map((model) => ({
        value: model.id,
        label: (model.displayName || model.name) + " · " + services.get(model.connectionId),
      }));
  }
  const languages = choices("chat");
  const embeddings = choices("embedding");
  const missing = !languages.length || !embeddings.length;
  const effortOptions = useEffortOptions();
  function effortSettings(key: keyof Scenes, { modelId, api }: Scenes["chat"]) {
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
  function clearUnsupportedEffort(key: keyof Scenes) {
    const current = form.state.values[key];
    const { levels } = effortSettings(key, current);
    if (current.reasoningEffort && !levels?.includes(current.reasoningEffort)) {
      form.setFieldValue(`${key}.reasoningEffort`, null);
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
        submitDisabled={missing || needsEffort}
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
          const { levels, required } = key === "chat" ? chat : effortSettings(key, values[key]);
          const efforts = effortOptions(levels, required);
          const syncEffort = () => clearUnsupportedEffort(key);
          return (
            <section
              key={key}
              aria-labelledby={heading + key}
              className="space-y-3 rounded-xl border bg-muted/20 p-4"
            >
              <h3 id={heading + key} className="flex items-center gap-2 text-sm font-semibold">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground ring-1 ring-border/70">
                  <HugeiconsIcon aria-hidden icon={icon} className="size-3.5" />
                </span>
                {t(key)}
              </h3>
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
                    value={field.state.value || null}
                  />
                )}
              </form.AppField>
              <div className={efforts.length ? "grid items-start gap-3 sm:grid-cols-2" : undefined}>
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
                        value={required ? field.state.value : (field.state.value ?? "default")}
                        onValueChange={(value) =>
                          field.handleChange(value === "default" ? null : value)
                        }
                      />
                    )}
                  </form.AppField>
                ) : null}
              </div>
              {key === "memory" ? (
                <div className="border-t border-border/60 pt-3">
                  <form.AppField name="memory.embeddingModelId" validators={selection}>
                    {(field) => (
                      <field.Select
                        required
                        label={t("embedding")}
                        items={embeddings}
                        disabled={!embeddings.length}
                        value={field.state.value || null}
                        placeholder={t("select")}
                        descriptionClassName="text-xs"
                        description={
                          catalog.scenes &&
                          field.state.value !== catalog.scenes.memory.embeddingModelId
                            ? t("reembed")
                            : undefined
                        }
                      />
                    )}
                  </form.AppField>
                </div>
              ) : null}
            </section>
          );
        })}
      </form.Sheet>
    </form.AppForm>
  );
}
