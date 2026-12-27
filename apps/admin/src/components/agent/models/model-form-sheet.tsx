import {
  AlertCircleIcon,
  CheckmarkCircle01Icon,
  CloudIcon,
  RefreshIcon,
  ServerIcon,
  TestTube01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import {
  agentModelApis,
  defaultModelProtocol,
  modelProtocols,
  PERMISSIONS,
  resolveModelProtocol,
  validationMessage,
  type AgentModelApi,
} from "@tenson/shared";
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
import { Switch } from "@tenson/ui/components/switch";
import { useState, useRef, useEffect } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../../lib/api/api-action";
import { $api, apiFetchClient } from "../../../lib/api/client";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { INTEGER_NUMBER_FORMAT } from "../../../lib/table/sort-order";
import { Can } from "../../auth/can";
import { formValidation, useAdminForm, useDialogFormAction } from "../../form/admin-form";
import {
  type AgentModel,
  type ModelCatalog,
  lastConnectionName,
  modelTypes,
  typeIcons,
  typeStyles,
  useProviderName,
} from "./model-catalog";
import {
  ModelConnectionFields,
  connectionBody,
  connectionSchema,
  newConnection,
} from "./model-connection-fields";
import { ModelDiscoveryList, type ModelDiscovery } from "./model-discovery-list";
import { protocolLabels } from "./model-protocols";
import { ModelProviderPicker, ProviderMark } from "./model-provider-picker";

function accessOptions(catalog: ModelCatalog, type: AgentModel["type"], ollama: boolean) {
  const providers = catalog.providers.filter(
    (provider) => (provider.id === "ollama") === ollama && provider.types.includes(type),
  );
  const connections = catalog.connections.filter((connection) =>
    providers.some((provider) => provider.id === connection.provider),
  );
  return { providers, connections };
}

const allReasoningEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type ReasoningEffortLevel = (typeof allReasoningEfforts)[number];

const modelSchema = z
  .object({
    name: z.string().trim().max(256),
    selected: z.array(z.string()),
    displayName: z.string().trim().max(128),
    type: z.enum(modelTypes),
    api: z.enum(agentModelApis),
    contextWindow: z.int32().positive().nullable(),
    inputPricePerMillion: z.int32().nonnegative().nullable(),
    outputPricePerMillion: z.int32().nonnegative().nullable(),
    reasoningEfforts: z.array(z.enum(allReasoningEfforts)),
    supportsVision: z.boolean(),
    enabled: z.boolean(),
    connectionId: z.string(),
    connection: connectionSchema().nullable(),
  })
  .refine(({ name, selected }) => !!name || selected.length > 0, {
    path: ["name"],
    error: validationMessage("validation.agentModelNameRequired"),
  });

export function ModelFormSheet({
  catalog,
  editing,
  initialType = "llm",
  onClose,
}: {
  catalog: ModelCatalog;
  editing?: AgentModel;
  initialType?: AgentModel["type"];
  onClose: () => void;
}) {
  const t = useTranslations("agent.models");
  const sceneLabels = useTranslations("agent.settings.scenes");
  const debugLabels = useTranslations("agent.models.debug");
  const common = useTranslations("system.common");
  const providerName = useProviderName();
  const queryClient = useQueryClient();
  const canUpdateSettings = useHasPermission(PERMISSIONS.AGENT_SETTING_UPDATE);
  const hasEnabledLlm = catalog.items.some((item) => item.type === "llm" && item.enabled);
  const offerDefaultChat = !editing && !hasEnabledLlm && canUpdateSettings;
  const [setAsDefaultChat, setSetAsDefaultChat] = useState(offerDefaultChat);
  const save = useDialogFormAction(onClose);

  async function maybeAssignDefaultChat(
    modelId: string | undefined,
    providerId: string,
    selectedApi?: AgentModelApi,
  ) {
    if (!offerDefaultChat || !setAsDefaultChat || !modelId) return;
    try {
      const current = await apiFetchClient.GET("/api/agents/settings/scenes");
      if (current.error || current.data.scenes !== null) return;
      const api = resolveModelProtocol(providerId, selectedApi);
      const updated = await apiFetchClient.PUT("/api/agents/settings/scenes", {
        body: {
          chat: { modelId, api, reasoningEffort: null },
          memory: null,
          knowledge: null,
          evaluation: null,
          attachmentTranscriptionModelId: null,
        },
      });
      if (!updated.error) {
        await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.agentModels);
      }
    } catch {
      // Optional onboarding helper: model creation has already succeeded.
    }
  }
  const test = useApiAction();
  const discovery = useApiAction();
  const [directory, setDirectory] = useState<ModelDiscovery | null>(null);
  const [directoryError, setDirectoryError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const [result, setResult] = useState<"success" | "error" | null>(null);
  const getProvider = (id: string) => catalog.providers.find((item) => item.id === id)!;
  const defaultType = editing?.type ?? initialType;
  const initial = accessOptions(catalog, defaultType, false);
  const firstConnection = editing
    ? catalog.connections.find((item) => item.id === editing.connectionId)
    : initial.connections[0];
  const firstProvider = initial.providers[0]!;
  const initialProviderId = firstConnection?.provider ?? firstProvider.id;
  const form = useAdminForm({
    defaultValues: {
      connectionId: firstConnection?.id ?? "",
      connection: firstConnection ? null : newConnection(firstProvider),
      type: defaultType,
      api: resolveModelProtocol(initialProviderId, editing?.api),
      name: editing?.name ?? "",
      selected: [] as string[],
      displayName: editing?.displayName ?? "",
      contextWindow: editing?.contextWindow ?? null,
      inputPricePerMillion: editing?.inputPricePerMillion ?? null,
      outputPricePerMillion: editing?.outputPricePerMillion ?? null,
      reasoningEfforts: (editing?.reasoningEfforts ?? []) as ReasoningEffortLevel[],
      supportsVision: editing?.supportsVision ?? false,
      enabled: editing?.enabled ?? true,
    },
    ...formValidation(modelSchema),
    listeners: {
      onChange: ({ fieldApi, formApi }) => {
        setResult(null);
        // 公开目录只取决于服务商和模型类型。先勾选再填写密钥也应保留选择。
        const field = fieldApi.name;
        const draft = formApi.state.values.connection;
        const credentialsChanged =
          field.startsWith("connection.") &&
          field !== "connection.name" &&
          draft &&
          getProvider(draft.provider).directorySource !== "public";
        if (field === "connectionId" || field === "connection" || field === "connection.provider") {
          const nextProviderId = draft
            ? draft.provider
            : (catalog.connections.find((c) => c.id === formApi.state.values.connectionId)
                ?.provider ?? "");
          if (nextProviderId) {
            const currentApi = formApi.state.values.api;
            if (!modelProtocols(nextProviderId).includes(currentApi)) {
              formApi.setFieldValue("api", defaultModelProtocol(nextProviderId));
            }
          }
        }
        if (
          field === "type" ||
          field === "connectionId" ||
          field === "connection" ||
          credentialsChanged
        ) {
          request.current?.abort();
          setDirectory(null);
          setDirectoryError("");
          if (formApi.state.values.selected.length) formApi.setFieldValue("selected", []);
        }
      },
    },
    onSubmitMeta: { test: false },
    onSubmit: async ({ value, meta, formApi }) => {
      if (discovery.pending) return;
      const {
        connection,
        connectionId,
        selected,
        type,
        api: selectedApi,
        supportsVision,
        contextWindow,
        inputPricePerMillion,
        outputPricePerMillion,
        reasoningEfforts,
        enabled,
        name,
        displayName,
      } = modelSchema.parse(value);
      if (localBlocked) return;
      const target = connection ? { connection: connectionBody(connection) } : { connectionId };
      const picked = new Set(selected);
      const items = directory?.items.filter((item) => picked.has(item.name));
      if (items && !items.length) return;
      if (items && !meta.test) {
        const targetProvider = connection
          ? connection.provider
          : (catalog.connections.find((c) => c.id === connectionId)?.provider ?? "");
        const effectiveApi =
          type === "llm" ? resolveModelProtocol(targetProvider, selectedApi) : undefined;
        let createdModelId: string | undefined;
        const ok = await save.run(
          async (api) => {
            const res = await api.POST("/api/agents/models/batch", {
              body: {
                ...target,
                type,
                ...(effectiveApi ? { api: effectiveApi } : {}),
                enabled,
                items,
              },
            });
            createdModelId = res.data?.items[0]?.id;
            return res;
          },
          {
            fallbackError: t("saveFailed"),
            successMessage: t("batchSaved", { count: items.length }),
            invalidateKeys: INVALIDATE_SCOPES.agentModels,
          },
        );
        if (ok && type === "llm" && enabled) {
          await maybeAssignDefaultChat(createdModelId, targetProvider, effectiveApi);
        }
        return;
      }
      const targetProvider = connection
        ? connection.provider
        : (catalog.connections.find((c) => c.id === connectionId)?.provider ?? "");
      const effectiveApi =
        type === "llm" ? resolveModelProtocol(targetProvider, selectedApi) : undefined;
      const body = {
        ...target,
        ...(type === "llm" && {
          api: effectiveApi,
          contextWindow: contextWindow ?? (editing ? null : undefined),
          outputPricePerMillion: outputPricePerMillion ?? (editing ? null : undefined),
          ...(reasoningEfforts.length
            ? { reasoningEfforts }
            : editing?.reasoningEfforts?.length
              ? { reasoningEfforts: null }
              : {}),
        }),
        ...((type === "llm" || type === "embedding") && {
          inputPricePerMillion: inputPricePerMillion ?? (editing ? null : undefined),
        }),
        type,
        enabled,
        ...(items
          ? items[0]!
          : { name, displayName, supportsVision: type === "llm" ? supportsVision : false }),
      };
      if (meta.test) {
        setResult(null);
        const ok = await test.run((api) => api.POST("/api/agents/models/test", { body }), {
          fallbackError: t("testFailed"),
        });
        // 测试期间仍可编辑。返回结果仅适用于发起请求时的草稿。
        if (formApi.state.values === value) setResult(ok ? "success" : "error");
        return;
      }
      let createdModelId: string | undefined;
      const ok = await save.run(
        async (api) => {
          if (editing) {
            return api.PUT("/api/agents/models/{id}", {
              params: { path: { id: editing.id } },
              body,
            });
          }
          const res = await api.POST("/api/agents/models", { body });
          createdModelId = res.data?.id;
          return res;
        },
        {
          fallbackError: t("saveFailed"),
          successMessage: t(editing ? "updated" : "created"),
          invalidateKeys: INVALIDATE_SCOPES.agentModels,
        },
      );
      if (ok && !editing && type === "llm" && enabled) {
        await maybeAssignDefaultChat(createdModelId, targetProvider, effectiveApi);
      }
    },
  });
  const selected = useSelector(form.store, (state) => state.values.selected);
  const connectionId = useSelector(form.store, (state) => state.values.connectionId);
  const newProvider = useSelector(form.store, (state) => state.values.connection?.provider);
  const type = useSelector(form.store, (state) => state.values.type);
  const connection = catalog.connections.find((item) => item.id === connectionId)!;
  const provider = getProvider(newProvider ?? connection.provider);
  const ollama = provider.id === "ollama";
  const installed = $api.useQuery(
    "get",
    "/api/agents/models/ollama",
    {},
    { enabled: ollama, retry: false },
  );
  const name = useSelector(form.store, (state) => state.values.name);
  const local = useTranslations("agent.models.ollama");
  const selectable =
    installed.data?.models
      .map((item) => item.name)
      .filter((id) => {
        const preset = provider.models.find((item) => item.name === id);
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
  const supportsOllama = catalog.providers.some(
    (item) => item.id === "ollama" && item.types.includes(type),
  );
  const { providers, connections } = accessOptions(catalog, type, ollama);
  const presetWindow = provider.models.find((model) => model.name === name.trim())?.contextWindow;
  const models = provider.models.filter((model) => model.type === type).map((model) => model.name);
  const released =
    editing && (newProvider || editing.connectionId !== connectionId)
      ? lastConnectionName(catalog, editing)
      : undefined;

  function showManual() {
    form.setFieldValue("selected", []);
    setDirectory(null);
    setDirectoryError("");
    setResult(null);
  }

  async function fetchDirectory() {
    const { connection, connectionId, type } = form.state.values;
    const controller = new AbortController();
    request.current = controller;
    setDirectoryError("");
    setResult(null);
    // 获取公开目录不需要发送本地名称、账户信息或密钥。
    const isPublic = provider.directorySource === "public";
    const target = connection
      ? {
          connection: {
            provider: connection.provider,
            baseUrl: connection.baseUrl.trim(),
            accountId: isPublic ? "" : connection.accountId.trim(),
            gatewayId: isPublic ? "" : connection.gatewayId.trim(),
            apiKey: isPublic ? undefined : connection.apiKey.trim() || undefined,
          },
        }
      : { connectionId };
    await discovery.run(
      (api) =>
        api.POST("/api/agents/models/discover", {
          body: { type, ...target },
          signal: controller.signal,
        }),
      {
        fallbackError: t("discoveryFailed"),
        notifyError: (message) => {
          if (!controller.signal.aborted) setDirectoryError(message);
        },
        onSuccess: (data) => {
          if (!data || controller.signal.aborted) return;
          const returned = new Set(data.items.map((item) => item.name));
          if (selected.length)
            form.setFieldValue(
              "selected",
              selected.filter((id) => returned.has(id)),
            );
          setDirectory(data);
        },
      },
    );
  }

  const submitLabel = directory ? t("batchSubmit", { count: selected.length }) : common("save");
  const oneModel = !directory || selected.length === 1;
  function selectProvider(next: ModelCatalog["providers"][number]) {
    // 连接名称可以沿用。换服务商时凭据、地址及网关信息都属于上一个目标。
    form.setFieldValue("connection", (draft) => ({
      ...newConnection(next),
      name: draft?.name ?? "",
    }));
  }

  function syncPresetVision(
    nextProvider: ModelCatalog["providers"][number],
    nextType: AgentModel["type"],
    modelName: string,
  ) {
    if (nextType !== "llm") {
      form.setFieldValue("supportsVision", false);
      return;
    }
    const preset = nextProvider.models.find(
      (item) => item.name === modelName && item.type === "llm",
    );
    if (preset) form.setFieldValue("supportsVision", preset.supportsVision);
  }

  function changeAccess(nextType: AgentModel["type"], local: boolean) {
    const choices = accessOptions(catalog, nextType, local);
    if (local !== ollama) {
      form.setFieldValue("name", "");
      form.setFieldValue("displayName", "");
      form.setFieldValue("supportsVision", false);
    }
    if ((local || ollama || !newProvider) && choices.connections.length) {
      form.setFieldValue("connection", null);
      form.setFieldValue("connectionId", choices.connections[0]!.id);
    } else if (!local && !ollama) {
      selectProvider(choices.providers[0]!);
    } else {
      form.setFieldValue("connection", newConnection(choices.providers[0]!));
      form.setFieldValue("connectionId", "");
    }
  }

  return (
    <form.AppForm>
      <form.Sheet
        onClose={onClose}
        title={
          <span className="flex items-center gap-2.5">
            <span
              className={`flex size-7 shrink-0 items-center justify-center rounded-lg ${typeStyles[type]}`}
            >
              <HugeiconsIcon aria-hidden icon={typeIcons[type]} className="size-4" />
            </span>
            {t(editing ? "edit" : "create")}
          </span>
        }
        submitLabel={submitLabel}
        submitDisabled={localBlocked || discovery.pending || (!!directory && !selected.length)}
        submitPendingLabel={test.pending ? submitLabel : undefined}
        footerAction={
          <Can permission={PERMISSIONS.AGENT_MODEL_TEST}>
            <Button
              className={
                result === "success"
                  ? "mr-auto border-emerald-500/40 text-emerald-700 hover:bg-emerald-500/5 hover:text-emerald-700 dark:border-emerald-500/40 dark:text-emerald-400"
                  : result === "error"
                    ? "mr-auto border-destructive/40 text-destructive hover:bg-destructive/5 hover:text-destructive"
                    : "mr-auto"
              }
              type="button"
              size="sm"
              variant="outline"
              disabled={
                localBlocked || !oneModel || discovery.pending || test.pending || save.pending
              }
              onClick={() => form.handleSubmit({ test: true })}
            >
              <HugeiconsIcon
                aria-hidden
                className={test.pending ? "animate-spin" : undefined}
                icon={
                  test.pending
                    ? RefreshIcon
                    : result === "success"
                      ? CheckmarkCircle01Icon
                      : result === "error"
                        ? AlertCircleIcon
                        : TestTube01Icon
                }
              />
              {test.pending ? t("testing") : t("testModel")}
            </Button>
          </Can>
        }
        footerNote={
          <Can permission={PERMISSIONS.AGENT_MODEL_TEST}>
            <output
              data-result={result}
              className="flex items-center gap-1.5 text-xs text-muted-foreground data-[result=error]:text-destructive data-[result=success]:text-emerald-700 dark:data-[result=success]:text-emerald-400"
            >
              {result === "success" ? (
                <HugeiconsIcon
                  aria-hidden
                  icon={CheckmarkCircle01Icon}
                  className="size-3.5 shrink-0"
                />
              ) : result === "error" ? (
                <HugeiconsIcon aria-hidden icon={AlertCircleIcon} className="size-3.5 shrink-0" />
              ) : null}
              <span>
                {result === "success"
                  ? t("testPassed")
                  : result === "error"
                    ? t("testFailed")
                    : t(oneModel ? "testHint" : "testOne")}
              </span>
            </output>
          </Can>
        }
      >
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
                    syncPresetVision(provider, next, form.state.values.name);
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
                              connections.find((item) => item.id === connectionId) ??
                              connections[0]!;
                            form.setFieldValue("connectionId", existing.id);
                            field.handleChange(null);
                          }
                        }}
                      >
                        <SegmentedControlIndicator />
                        <SegmentedControlItem value="existing">
                          {t("existing")}
                        </SegmentedControlItem>
                        <SegmentedControlItem value="new">
                          {t("newConnection")}
                        </SegmentedControlItem>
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
                                syncPresetVision(provider, type, value);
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
                                anchor={
                                  '[id="' + attrs.id + '-anchor"] > [data-slot="input-group"]'
                                }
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
                        onValueChange={(id) => selectProvider(getProvider(id))}
                      />
                      <ModelConnectionFields fields="connection" form={form} />
                    </div>
                  ) : (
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
                  )}
                </div>
              )}
              {released ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs leading-relaxed text-destructive"
                >
                  <HugeiconsIcon
                    aria-hidden
                    icon={AlertCircleIcon}
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <span>{t("rebindLast", { connection: released })}</span>
                </div>
              ) : null}
            </section>
          )}
        </form.AppField>
        <section className="space-y-4 rounded-xl border bg-muted/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t("modelSettings")}</h3>
            <div className="flex flex-wrap items-center gap-1.5">
              {directory ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={discovery.pending || test.pending || save.pending}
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
                  disabled={discovery.pending || test.pending || save.pending}
                >
                  <HugeiconsIcon
                    aria-hidden
                    icon={RefreshIcon}
                    className={discovery.pending ? "animate-spin" : undefined}
                  />
                  {t(
                    discovery.pending ? "discovering" : directory ? "refreshDirectory" : "discover",
                  )}
                </Button>
              ) : null}
            </div>
          </div>
          {directoryError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs leading-relaxed text-destructive"
            >
              <HugeiconsIcon
                aria-hidden
                icon={AlertCircleIcon}
                className="mt-0.5 size-4 shrink-0"
              />
              <span>{directoryError}</span>
            </div>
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
                            !newProvider &&
                            item.connectionId === connectionId &&
                            item.type === type,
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
                            syncPresetVision(provider, type, next);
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
                        onCheckedChange={setSetAsDefaultChat}
                      />
                    </div>
                  ) : null
                }
              </form.Subscribe>
            ) : null}
          </div>
        </section>
      </form.Sheet>
    </form.AppForm>
  );
}
