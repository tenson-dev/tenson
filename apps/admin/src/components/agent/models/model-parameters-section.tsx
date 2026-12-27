import { AlertCircleIcon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { modelProtocols } from "@tenson/shared";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@tenson/ui/components/combobox";
import { Switch } from "@tenson/ui/components/switch";
import { useTranslations } from "use-intl";

import { INTEGER_NUMBER_FORMAT } from "../../../lib/table/sort-order";
import { syncPresetVision, type ModelAccess } from "./model-access-section";
import { type AgentModel, type ModelCatalog } from "./model-catalog";
import { ModelDiscoveryList } from "./model-discovery-list";
import type { ModelForm } from "./model-form-sheet";
import { protocolLabels } from "./model-protocols";
import type { useModelDirectory } from "./use-model-directory";

export const allReasoningEfforts = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export function ModelParametersSection({
  form,
  catalog,
  editing,
  access,
  discovery,
  busy,
  clearResult,
  offerDefaultChat,
  setAsDefaultChat,
  onDefaultChatChange,
}: {
  form: ModelForm;
  catalog: ModelCatalog;
  editing?: AgentModel;
  access: ModelAccess;
  discovery: ReturnType<typeof useModelDirectory>;
  busy: boolean;
  clearResult: () => void;
  offerDefaultChat: boolean;
  setAsDefaultChat: boolean;
  onDefaultChatChange: (checked: boolean) => void;
}) {
  const { provider, connectionId, newProvider, type, ollama, name } = access;
  const { directory, directoryError } = discovery;
  const t = useTranslations("agent.models");
  const sceneLabels = useTranslations("agent.settings.scenes");
  const debugLabels = useTranslations("agent.models.debug");
  const presetWindow = provider.models.find((model) => model.name === name.trim())?.contextWindow;
  const models = provider.models.filter((model) => model.type === type).map((model) => model.name);

  function showManual() {
    form.setFieldValue("selected", []);
    discovery.reset();
    clearResult();
  }
  function fetchDirectory() {
    clearResult();
    return discovery.fetchDirectory(form, provider);
  }
  return (
    <section className="space-y-4 rounded-xl border bg-muted/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("modelSettings")}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {directory ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={discovery.pending || busy}
              onClick={showManual}
            >
              {t("manual")}
            </Button>
          ) : null}
          {!editing && !ollama ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="bg-background"
              onClick={() => void fetchDirectory()}
              disabled={discovery.pending || busy}
            >
              <HugeiconsIcon
                aria-hidden
                icon={RefreshIcon}
                className={discovery.pending ? "animate-spin" : undefined}
              />
              {t(discovery.pending ? "discovering" : directory ? "refreshDirectory" : "discover")}
            </Button>
          ) : null}
        </div>
      </div>
      {directoryError ? (
        <Alert variant="destructive">
          <HugeiconsIcon aria-hidden icon={AlertCircleIcon} />
          <AlertDescription>{directoryError}</AlertDescription>
        </Alert>
      ) : null}
      {ollama ? null : directory ? (
        <form.AppField name="selected">
          {(field) => (
            <ModelDiscoveryList
              directory={directory}
              added={
                new Set(
                  catalog.items
                    .filter(
                      (item) =>
                        !newProvider && item.connectionId === connectionId && item.type === type,
                    )
                    .map((item) => item.name),
                )
              }
              selected={field.state.value}
              onChange={field.handleChange}
            />
          )}
        </form.AppField>
      ) : (
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <form.AppField name="name">
            {(field) =>
              models.length === 0 ? (
                <field.Text
                  required
                  autoComplete="off"
                  label={t("name")}
                  maxLength={256}
                  placeholder={t("idPlaceholder")}
                />
              ) : (
                <field.Control label={t("name")} required>
                  {(attrs) => (
                    <Combobox
                      allowCustomValue
                      items={models}
                      query={field.state.value}
                      onQueryChange={(next) => {
                        field.handleChange(next);
                        syncPresetVision(form, provider, type, next);
                      }}
                    >
                      <div id={`${attrs.id}-anchor`}>
                        <ComboboxInput
                          {...attrs}
                          required
                          maxLength={256}
                          placeholder={t("idPlaceholder")}
                          className="w-full border-input bg-background shadow-xs"
                        />
                      </div>
                      <ComboboxContent
                        anchor={`[id="${attrs.id}-anchor"] > [data-slot="input-group"]`}
                      >
                        <ComboboxList>
                          {models.map((name) => (
                            <ComboboxItem value={name} key={name}>
                              {name}
                            </ComboboxItem>
                          ))}
                        </ComboboxList>
                        <ComboboxEmpty>{t("customModel")}</ComboboxEmpty>
                      </ComboboxContent>
                    </Combobox>
                  )}
                </field.Control>
              )
            }
          </form.AppField>
          <form.AppField name="displayName">
            {(field) => (
              <field.Text
                label={t("displayName")}
                maxLength={128}
                placeholder={t("displayPlaceholder")}
              />
            )}
          </form.AppField>
        </div>
      )}
      {type === "llm" ? (
        <form.AppField name="api">
          {(field) => {
            const protocols = modelProtocols(provider.id).map((value) => ({
              value,
              label: protocolLabels[value],
            }));
            return (
              <field.Select
                disabled={protocols.length === 1}
                label={sceneLabels("api")}
                items={protocols}
              />
            );
          }}
        </form.AppField>
      ) : null}
      {!directory && (type === "llm" || type === "embedding") ? (
        <div className="space-y-3">
          {type === "llm" && (
            <form.AppField name="contextWindow">
              {(field) => (
                <field.Number
                  label={t("contextWindow")}
                  min={1}
                  max={2147483647}
                  step={1}
                  format={INTEGER_NUMBER_FORMAT}
                  placeholder={presetWindow ? String(presetWindow) : t("defaultWindow")}
                />
              )}
            </form.AppField>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <form.AppField name="inputPricePerMillion">
              {(field) => (
                <field.Number
                  label={t("inputPrice")}
                  min={0}
                  max={2147483647}
                  step={1}
                  format={INTEGER_NUMBER_FORMAT}
                />
              )}
            </form.AppField>
            {type === "llm" && (
              <form.AppField name="outputPricePerMillion">
                {(field) => (
                  <field.Number
                    label={t("outputPrice")}
                    min={0}
                    max={2147483647}
                    step={1}
                    format={INTEGER_NUMBER_FORMAT}
                  />
                )}
              </form.AppField>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{t("priceHint")}</p>
        </div>
      ) : null}
      {type === "llm" && !directory ? (
        <div className="space-y-4 border-t border-border/60 pt-3">
          <form.AppField name="supportsVision">
            {(field) => (
              <field.Switch
                fieldClassName="w-full"
                label={t("supportsVision")}
                description={t("supportsVisionHint")}
                descriptionClassName="text-xs"
              />
            )}
          </form.AppField>
          <form.AppField name="reasoningEfforts">
            {(field) => (
              <field.Control
                group
                label={t("reasoningEfforts")}
                description={t("reasoningEffortsHint")}
                descriptionClassName="text-xs"
              >
                {(attrs) => (
                  <fieldset
                    aria-describedby={attrs["aria-describedby"]}
                    aria-labelledby={attrs["aria-labelledby"]}
                    className="flex flex-wrap gap-1.5 border-0 p-0"
                    id={attrs.id}
                  >
                    {allReasoningEfforts.map((level) => {
                      const active = field.state.value.includes(level);
                      return (
                        <Button
                          key={level}
                          type="button"
                          size="xs"
                          variant={active ? "default" : "outline"}
                          aria-pressed={active}
                          onClick={() => {
                            const next = active
                              ? field.state.value.filter((item) => item !== level)
                              : allReasoningEfforts.filter(
                                  (item) => item === level || field.state.value.includes(item),
                                );
                            field.handleChange(next);
                          }}
                        >
                          {debugLabels(level)}
                        </Button>
                      );
                    })}
                  </fieldset>
                )}
              </field.Control>
            )}
          </form.AppField>
        </div>
      ) : null}
      <div className="space-y-3 border-t border-border/60 pt-3">
        <form.AppField name="enabled">
          {(field) => <field.Switch fieldClassName="w-full" label={t("enabled")} />}
        </form.AppField>
        {offerDefaultChat && type === "llm" ? (
          <form.Subscribe selector={(state) => state.values.enabled}>
            {(isEnabled) =>
              isEnabled ? (
                <div className="flex items-start justify-between gap-3 rounded-lg border border-border/70 bg-background px-3.5 py-2.5">
                  <label
                    className="min-w-0 cursor-pointer space-y-0.5"
                    htmlFor="model-set-default-chat"
                  >
                    <div className="text-sm font-medium text-foreground">
                      {t("setAsDefaultChat")}
                    </div>
                    <p className="text-xs text-muted-foreground">{t("setAsDefaultChatHint")}</p>
                  </label>
                  <Switch
                    checked={setAsDefaultChat}
                    id="model-set-default-chat"
                    onCheckedChange={onDefaultChatChange}
                  />
                </div>
              ) : null
            }
          </form.Subscribe>
        ) : null}
      </div>
    </section>
  );
}
