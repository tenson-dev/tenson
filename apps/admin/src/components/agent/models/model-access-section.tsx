import { AlertCircleIcon, CloudIcon, RefreshIcon, ServerIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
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
import { RadioGroup, RadioGroupItem } from "@tenson/ui/components/radio-group";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import {
  type AgentModel,
  type ModelCatalog,
  lastConnectionName,
  modelTypes,
  typeIcons,
  useProviderName,
} from "./model-catalog";
import { ModelConnectionFields, newConnection } from "./model-connection-fields";
import type { ModelForm } from "./model-form-sheet";
import { ModelProviderPicker, ProviderMark } from "./model-provider-picker";

export function accessOptions(catalog: ModelCatalog, type: AgentModel["type"], ollama: boolean) {
  const providers = catalog.providers.filter(
    (provider) => (provider.id === "ollama") === ollama && provider.types.includes(type),
  );
  const connections = catalog.connections.filter((connection) =>
    providers.some((provider) => provider.id === connection.provider),
  );
  return { providers, connections };
}

export function useModelAccess(
  catalog: ModelCatalog,
  {
    type,
    name,
    connectionId,
    newProvider,
  }: Pick<AgentModel, "type" | "name" | "connectionId"> & { newProvider?: string },
  editing?: AgentModel,
) {
  const connection = catalog.connections.find((item) => item.id === connectionId);
  const provider = catalog.providers.find(
    (item) => item.id === (newProvider ?? connection?.provider),
  );
  const ollama = provider?.id === "ollama";
  const installed = $api.useQuery(
    "get",
    "/api/agents/models/ollama",
    {},
    { enabled: ollama, retry: false },
  );
  const selectable =
    installed.data?.models
      .map((item) => item.name)
      .filter((id) => {
        const preset = provider?.models.find((item) => item.name === id);
        return (
          (!preset || preset.type === type) &&
          !catalog.items.some(
            (item) =>
              item.id !== editing?.id &&
              item.connectionId === connectionId &&
              item.type === type &&
              item.name === id,
          )
        );
      }) ?? [];
  const localBlocked =
    ollama && (installed.isFetching || installed.isError || !selectable.includes(name));

  return {
    provider,
    connection,
    connectionId,
    newProvider,
    type,
    ollama,
    installed,
    selectable,
    localBlocked,
    name,
  };
}

export type ModelAccess = ReturnType<typeof useModelAccess> & {
  provider: ModelCatalog["providers"][number];
};

export function syncPresetVision(
  form: ModelForm,
  nextProvider: ModelCatalog["providers"][number],
  nextType: AgentModel["type"],
  modelName: string,
) {
  if (nextType !== "llm") {
    form.setFieldValue("supportsVision", false);
    return;
  }
  const preset = nextProvider.models.find((item) => item.name === modelName && item.type === "llm");
  if (preset) form.setFieldValue("supportsVision", preset.supportsVision);
}

export function ModelAccessSection({
  form,
  catalog,
  editing,
  access,
}: {
  form: ModelForm;
  catalog: ModelCatalog;
  editing?: AgentModel;
  access: ModelAccess;
}) {
  const { provider, connection, connectionId, newProvider, type, ollama, installed, selectable } =
    access;
  const t = useTranslations("agent.models");
  const providerName = useProviderName();
  const local = useTranslations("agent.models.ollama");
  const supportsOllama = catalog.providers.some(
    (item) => item.id === "ollama" && item.types.includes(type),
  );
  const { providers, connections } = accessOptions(catalog, type, ollama);
  const released =
    editing && (newProvider || editing.connectionId !== connectionId)
      ? lastConnectionName(catalog, editing)
      : undefined;

  function selectProvider(next: ModelCatalog["providers"][number]) {
    // 连接名称可以沿用。换服务商时凭据、地址及网关信息都属于上一个目标。
    form.setFieldValue("connection", (draft) => ({
      ...newConnection(next),
      name: draft?.name ?? "",
    }));
  }

  function changeAccess(nextType: AgentModel["type"], local: boolean) {
    const choices = accessOptions(catalog, nextType, local);
    const nextProvider = choices.providers[0];
    const nextConnection = choices.connections[0];
    if (!nextProvider) return;
    if (local !== ollama) {
      form.setFieldValue("name", "");
      form.setFieldValue("displayName", "");
      form.setFieldValue("supportsVision", false);
    }
    if ((local || ollama || !newProvider) && nextConnection) {
      form.setFieldValue("connection", null);
      form.setFieldValue("connectionId", nextConnection.id);
    } else if (!local && !ollama) {
      selectProvider(nextProvider);
    } else {
      form.setFieldValue("connection", newConnection(nextProvider));
      form.setFieldValue("connectionId", "");
    }
  }

  return (
    <>
      <form.AppField name="type">
        {(field) => (
          <field.Control
            group
            label={t("type")}
            fieldClassName="gap-2.5"
            labelClassName="font-semibold"
          >
            {(attrs) => (
              <RadioGroup
                {...attrs}
                name={field.name}
                value={type}
                className="flex flex-wrap gap-1.5"
                onValueChange={(value) => {
                  const next = modelTypes.find((item) => item === value);
                  if (!next || next === type) return;
                  field.handleChange(next);
                  // 用户先选类型。只有当前服务商不支持时才换接入配置。
                  if (!provider.types.includes(next)) changeAccess(next, false);
                  else if (ollama) form.setFieldValue("name", "");
                  const preset = provider.models.find(
                    (item) => item.name === form.state.values.name,
                  );
                  if (preset && preset.type !== next) form.setFieldValue("name", "");
                  syncPresetVision(form, provider, next, form.state.values.name);
                }}
              >
                {modelTypes.map((value) => {
                  const id = attrs.id + "-" + value;
                  return (
                    <label
                      key={value}
                      htmlFor={id}
                      className="relative flex h-9 flex-auto cursor-pointer items-center justify-center gap-1.5 rounded-lg border bg-background px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-muted/40 hover:text-foreground has-data-checked:border-foreground/70 has-data-checked:bg-muted/80 has-data-checked:text-foreground has-data-checked:shadow-xs has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/30"
                    >
                      <RadioGroupItem
                        id={id}
                        disabled={
                          !provider.types.includes(value) &&
                          !catalog.providers.some(
                            (item) => item.id !== "ollama" && item.types.includes(value),
                          )
                        }
                        className="absolute inset-0 aspect-auto size-full cursor-pointer opacity-0 after:hidden"
                        value={value}
                      />
                      <HugeiconsIcon
                        aria-hidden
                        icon={typeIcons[value]}
                        className="size-3.5 shrink-0"
                      />
                      <span>{t(value)}</span>
                    </label>
                  );
                })}
              </RadioGroup>
            )}
          </field.Control>
        )}
      </form.AppField>
      {/* 来源和连接方式共用一次字段注册，隐藏连接方式时仍能监听草稿变化并清除旧测试结果。 */}
      <form.AppField name="connection">
        {(field) => (
          <section className="space-y-4 rounded-xl border bg-muted/20 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{t("accessSettings")}</h3>
              {!ollama && connections.length ? (
                <field.Control
                  group
                  label={t("mode")}
                  fieldClassName="w-auto"
                  labelClassName="sr-only"
                >
                  {(attrs) => (
                    <SegmentedControl
                      {...attrs}
                      size="sm"
                      value={newProvider ? "new" : "existing"}
                      onValueChange={(mode) => {
                        if (!mode) return;
                        if (mode === "new") field.handleChange(newConnection(provider));
                        else {
                          const existing =
                            connections.find((item) => item.id === connectionId) ?? connections[0];
                          if (!existing) return;
                          form.setFieldValue("connectionId", existing.id);
                          field.handleChange(null);
                        }
                      }}
                    >
                      <SegmentedControlIndicator />
                      <SegmentedControlItem value="existing">{t("existing")}</SegmentedControlItem>
                      <SegmentedControlItem value="new">{t("newConnection")}</SegmentedControlItem>
                    </SegmentedControl>
                  )}
                </field.Control>
              ) : null}
            </div>
            <field.Control
              group
              horizontal
              label={t("source")}
              labelClassName="text-xs font-medium text-muted-foreground"
            >
              {(attrs) => (
                <SegmentedControl
                  {...attrs}
                  size="sm"
                  value={ollama ? "ollama" : "api"}
                  onValueChange={(value) => {
                    if (value) changeAccess(type, value === "ollama");
                  }}
                >
                  <SegmentedControlIndicator />
                  <SegmentedControlItem value="api">
                    <HugeiconsIcon aria-hidden icon={CloudIcon} className="size-3.5" />
                    {t("apiSource")}
                  </SegmentedControlItem>
                  <SegmentedControlItem value="ollama" disabled={!supportsOllama}>
                    <HugeiconsIcon aria-hidden icon={ServerIcon} className="size-3.5" />
                    Ollama
                  </SegmentedControlItem>
                </SegmentedControl>
              )}
            </field.Control>
            {ollama ? (
              <form.AppField name="name">
                {(field) => (
                  <field.Control required label={local("name")}>
                    {(attrs) => (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <Combobox<string>
                            items={selectable}
                            value={field.state.value || null}
                            onValueChange={(next) => {
                              const value = next ?? "";
                              field.handleChange(value);
                              syncPresetVision(form, provider, type, value);
                            }}
                            disabled={!selectable.length || installed.isError}
                          >
                            <div className="min-w-0 flex-1" id={attrs.id + "-anchor"}>
                              <ComboboxInput
                                {...attrs}
                                placeholder={t("searchDiscovered")}
                                className="w-full border-input bg-background shadow-xs"
                              />
                            </div>
                            <ComboboxContent
                              anchor={'[id="' + attrs.id + '-anchor"] > [data-slot="input-group"]'}
                            >
                              <ComboboxList>
                                {selectable.map((id) => (
                                  <ComboboxItem key={id} value={id}>
                                    {id}
                                  </ComboboxItem>
                                ))}
                              </ComboboxList>
                              <ComboboxEmpty>{t("noResults")}</ComboboxEmpty>
                            </ComboboxContent>
                          </Combobox>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={installed.isFetching}
                            onClick={() => void installed.refetch()}
                          >
                            <HugeiconsIcon
                              aria-hidden
                              icon={RefreshIcon}
                              className={installed.isFetching ? "animate-spin" : undefined}
                            />
                            {t("refreshDirectory")}
                          </Button>
                        </div>
                        {installed.isPending ? (
                          <p className="text-xs text-muted-foreground">{t("discovering")}</p>
                        ) : installed.isError || !installed.data.version ? (
                          <p role="alert" className="text-xs text-destructive">
                            {local("offline")}
                          </p>
                        ) : !installed.data.models.length ? (
                          <p className="text-xs text-muted-foreground">{local("empty")}</p>
                        ) : !selectable.length ||
                          (field.state.value && !selectable.includes(field.state.value)) ? (
                          <p className="text-xs text-muted-foreground">{t("directoryEmpty")}</p>
                        ) : null}
                      </div>
                    )}
                  </field.Control>
                )}
              </form.AppField>
            ) : (
              <div className="border-t border-border/60 pt-4">
                {newProvider ? (
                  <div className="grid items-start gap-4 sm:grid-cols-2">
                    <ModelProviderPicker
                      providers={providers}
                      value={newProvider}
                      onValueChange={(id) => {
                        const next = providers.find((item) => item.id === id);
                        if (next) selectProvider(next);
                      }}
                    />
                    <ModelConnectionFields fields="connection" form={form} />
                  </div>
                ) : connection ? (
                  <form.AppField name="connectionId">
                    {(field) => (
                      <field.Select
                        label={t("connection")}
                        items={connections.map((item) => ({ value: item.id, label: item.name }))}
                        descriptionClassName="text-xs"
                        description={
                          <span className="flex min-w-0 items-center gap-1.5">
                            <ProviderMark id={connection.provider} compact />
                            <span className="shrink-0 font-medium text-foreground/80">
                              {providerName(connection.provider)}
                            </span>
                            <span aria-hidden>·</span>
                            <code className="min-w-0 truncate" title={connection.baseUrl}>
                              {connection.baseUrl}
                            </code>
                          </span>
                        }
                      />
                    )}
                  </form.AppField>
                ) : null}
              </div>
            )}
            {released ? (
              <Alert variant="destructive">
                <HugeiconsIcon aria-hidden icon={AlertCircleIcon} />
                <AlertDescription>{t("rebindLast", { connection: released })}</AlertDescription>
              </Alert>
            ) : null}
          </section>
        )}
      </form.AppField>
    </>
  );
}
