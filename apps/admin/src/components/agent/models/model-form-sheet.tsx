import {
  AlertCircleIcon,
  CheckmarkCircle01Icon,
  RefreshIcon,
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
import { useState, useEffect } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../../lib/api/api-action";
import { apiFetchClient } from "../../../lib/api/client";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { Can } from "../../auth/can";
import { formValidation, useAdminForm, useDialogFormAction } from "../../form/admin-form";
import { ModelAccessSection, accessOptions, useModelAccess } from "./model-access-section";
import {
  type AgentModel,
  type ModelCatalog,
  modelTypes,
  typeIcons,
  typeStyles,
} from "./model-catalog";
import { connectionBody, connectionSchema, newConnection } from "./model-connection-fields";
import { ModelParametersSection, allReasoningEfforts } from "./model-parameters-section";
import { useModelDirectory } from "./use-model-directory";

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

interface ModelFormProps {
  catalog: ModelCatalog;
  editing?: AgentModel;
  initialType?: AgentModel["type"];
  onClose: () => void;
}

function useModelForm({ catalog, editing, initialType = "llm", onClose }: ModelFormProps) {
  const t = useTranslations("agent.models");
  const queryClient = useQueryClient();
  const canUpdateSettings = useHasPermission(PERMISSIONS.AGENT_SETTING_UPDATE);
  const hasEnabledLlm = catalog.items.some((item) => item.type === "llm" && item.enabled);
  const offerDefaultChat = !editing && !hasEnabledLlm && canUpdateSettings;
  const [setAsDefaultChat, onDefaultChatChange] = useState(offerDefaultChat);
  const save = useDialogFormAction(onClose);

  async function maybeAssignDefaultChat(
    modelId: string | undefined,
    providerId: string,
    selectedApi?: AgentModelApi,
  ) {
    if (!offerDefaultChat || !setAsDefaultChat || !modelId) return;
    try {
      const current = await apiFetchClient.GET("/api/agents/settings/scenes");
      if (current.error || current.data.scenes?.chat) return;
      const api = resolveModelProtocol(providerId, selectedApi);
      const updated = await apiFetchClient.PUT("/api/agents/settings/scenes", {
        body: {
          ...(current.data.scenes ?? {
            memory: null,
            knowledge: null,
            evaluation: null,
            attachmentTranscriptionModelId: null,
          }),
          chat: { modelId, api, reasoningEffort: null },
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
  const discovery = useModelDirectory();
  const { directory } = discovery;
  const [result, setResult] = useState<"success" | "error" | null>(null);
  const getProvider = (id: string | undefined) => catalog.providers.find((item) => item.id === id);
  const defaultType = editing?.type ?? initialType;
  const initial = accessOptions(catalog, defaultType, false);
  const firstConnection = editing
    ? catalog.connections.find((item) => item.id === editing.connectionId)
    : initial.connections[0];
  const firstProvider = initial.providers[0];
  const initialProviderId = firstConnection?.provider ?? firstProvider?.id;
  const form = useAdminForm({
    defaultValues: {
      connectionId: firstConnection?.id ?? "",
      connection:
        !editing && !firstConnection && firstProvider ? newConnection(firstProvider) : null,
      type: defaultType,
      api: resolveModelProtocol(initialProviderId ?? "", editing?.api),
      name: editing?.name ?? "",
      selected: [] as string[],
      displayName: editing?.displayName ?? "",
      contextWindow: editing?.contextWindow ?? null,
      inputPricePerMillion: editing?.inputPricePerMillion ?? null,
      outputPricePerMillion: editing?.outputPricePerMillion ?? null,
      reasoningEfforts: editing?.reasoningEfforts ?? [],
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
          getProvider(draft.provider)?.directorySource !== "public";
        const connectionChanged =
          field === "connectionId" || field === "connection" || field === "connection.provider";
        if (connectionChanged) {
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
        if (field === "type" || connectionChanged || credentialsChanged) {
          discovery.reset();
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
      const targetProvider = getProvider(
        connection?.provider ?? catalog.connections.find((c) => c.id === connectionId)?.provider,
      )?.id;
      if (!targetProvider) return;
      const effectiveApi =
        type === "llm" ? resolveModelProtocol(targetProvider, selectedApi) : undefined;
      if (items && !meta.test) {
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

  const connectionId = useSelector(form.store, (state) => state.values.connectionId);
  const newProvider = useSelector(form.store, (state) => state.values.connection?.provider);
  const type = useSelector(form.store, (state) => state.values.type);
  const name = useSelector(form.store, (state) => state.values.name);
  const access = useModelAccess(catalog, { connectionId, newProvider, type, name }, editing);
  const { localBlocked } = access;
  return {
    form,
    access,
    discovery,
    save,
    test,
    result,
    setResult,
    offerDefaultChat,
    setAsDefaultChat,
    onDefaultChatChange,
  };
}

export type ModelForm = ReturnType<typeof useModelForm>["form"];

export function ModelFormSheet(props: ModelFormProps) {
  const { catalog, editing, onClose } = props;
  const {
    form,
    access,
    discovery,
    save,
    test,
    result,
    setResult,
    offerDefaultChat,
    setAsDefaultChat,
    onDefaultChatChange,
  } = useModelForm(props);
  const { type, provider, localBlocked } = access;
  const { directory } = discovery;
  const t = useTranslations("agent.models");
  const common = useTranslations("system.common");
  const selected = useSelector(form.store, (state) => state.values.selected);
  useEffect(() => {
    if (!provider) onClose();
  }, [provider, onClose]);
  if (!provider) return null;
  const currentAccess = { ...access, provider };
  const submitLabel = directory ? t("batchSubmit", { count: selected.length }) : common("save");
  const oneModel = !directory || selected.length === 1;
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
        <ModelAccessSection
          form={form}
          catalog={catalog}
          editing={editing}
          access={currentAccess}
        />
        <ModelParametersSection
          form={form}
          catalog={catalog}
          editing={editing}
          access={currentAccess}
          discovery={discovery}
          busy={test.pending || save.pending}
          clearResult={() => setResult(null)}
          offerDefaultChat={offerDefaultChat}
          setAsDefaultChat={setAsDefaultChat}
          onDefaultChatChange={onDefaultChatChange}
        />
      </form.Sheet>
    </form.AppForm>
  );
}
