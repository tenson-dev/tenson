import {
  Add01Icon,
  AiVisionRecognitionIcon,
  Cancel01Icon,
  GridViewIcon,
  PlayCircleIcon,
  Search01Icon,
  SlidersHorizontalIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { DataTableRowActions } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Button, buttonVariants } from "@tenson/ui/components/button";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupButton,
} from "@tenson/ui/components/input-group";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Switch } from "@tenson/ui/components/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@tenson/ui/components/tabs";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { Can } from "../../auth/can";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { rowActionIcons } from "../../table/row-action-icons";
import { AdminPage } from "../../table/server-data-table";
import {
  type AgentModel,
  type ConnectedModel,
  type ModelConnection,
  lastConnectionName,
  modelTypes,
  typeIcons,
  typeStyles,
  useProviderName,
} from "./model-catalog";
import { ModelConnectionSheet } from "./model-connection-sheet";
import { ModelDebugSheet } from "./model-debug-sheet";
import { ModelFormSheet } from "./model-form-sheet";
import { ProviderMark } from "./model-provider-picker";
import { OllamaSheet } from "./ollama-sheet";

const categories = ["all", ...modelTypes] as const;

export function AgentModelsConsole({ impersonated = false }: { impersonated?: boolean }) {
  const t = useTranslations("agent.models");
  const common = useTranslations("system.common");
  const providerName = useProviderName();
  const query = $api.useQuery("get", "/api/agents/models", {}, { enabled: !impersonated });
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_MODEL_UPDATE);
  const canTest = useHasPermission(PERMISSIONS.AGENT_MODEL_TEST);
  const [debugId, setDebugId] = useState<string | null>(null);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_MODEL_DELETE);
  const remove = useConfirmAction<{ model: AgentModel; released?: string }>();
  const [editor, setEditor] = useState<"create" | AgentModel | null>(null);
  const [editingConnection, setEditingConnection] = useState<ModelConnection | null>(null);
  const toggle = useApiAction();
  const [category, setCategory] = useState<(typeof categories)[number]>("all");
  const [search, setSearch] = useState("");
  const canCreate = useHasPermission(PERMISSIONS.AGENT_MODEL_CREATE);
  if (impersonated) {
    return (
      <AdminPage title={t("title")}>
        <Alert>
          <AlertDescription>{t("impersonationBlocked")}</AlertDescription>
        </Alert>
      </AdminPage>
    );
  }
  const connections = new Map(query.data?.connections.map((item) => [item.id, item]));
  const models = (query.data?.items ?? []).flatMap((model) => {
    const connection = connections.get(model.connectionId);
    return connection ? [{ model, connection }] : [];
  });
  const counts = Map.groupBy(models, ({ model }) => model.type);
  const debug = models.find(({ model }) => model.id === debugId);
  const initialDebug = models.find(({ model }) => model.type === category) ?? models[0];
  const canAdd = query.data?.providers.some(
    (provider) =>
      provider.id !== "ollama" && provider.types.includes(category === "all" ? "llm" : category),
  );
  // 目标消失即结束本次编辑或调试，后续刷新恢复同一 ID 时也不重新打开。
  if (debugId && !debug) setDebugId(null);
  if (
    editor &&
    (editor === "create" ? !canAdd : !models.some(({ model }) => model.id === editor.id))
  )
    setEditor(null);
  if (editingConnection && !connections.has(editingConnection.id)) setEditingConnection(null);

  const keyword = search.trim().toLowerCase();
  const visible = models.filter(({ model, connection }) => {
    if (category !== "all" && model.type !== category) return false;
    return [model.name, model.displayName, connection.name, providerName(connection.provider)].some(
      (text) => text.toLowerCase().includes(keyword),
    );
  });
  function modelCard({ model, connection }: ConnectedModel) {
    const title = model.displayName || model.name;
    const rowLabel = `${title} (#${model.id})`;
    const vendor = providerName(connection.provider);
    return (
      <article
        key={model.id}
        aria-label={title}
        data-disabled={!model.enabled ? "" : undefined}
        className="group relative flex min-w-0 flex-col rounded-xl border bg-card text-card-foreground shadow-xs transition-[border-color,box-shadow,background-color] has-[>button]:hover:border-foreground/25 has-[>button]:hover:shadow-sm"
      >
        {canUpdate ? (
          <Button
            variant="link"
            aria-label={t("editNamed", { name: rowLabel })}
            title={title}
            className="absolute inset-0 size-full cursor-pointer rounded-xl"
            onClick={() => setEditor(model)}
          />
        ) : null}
        <div className="flex flex-1 items-center gap-3 p-3.5">
          <span
            className={`flex size-10 shrink-0 items-center justify-center rounded-xl transition-opacity group-data-disabled:opacity-55 ${typeStyles[model.type]}`}
          >
            <HugeiconsIcon aria-hidden icon={typeIcons[model.type]} className="size-5" />
          </span>
          <div className="min-w-0 flex-1 transition-opacity group-data-disabled:opacity-65">
            <h3
              className="truncate text-sm leading-snug font-semibold tracking-[-0.01em]"
              title={title}
            >
              {title}
            </h3>
            <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <span className="shrink-0">{t(model.type)}</span>
              {model.supportsVision ? (
                <Badge
                  variant="secondary"
                  className="h-4.5 shrink-0 gap-1 rounded-sm px-1.5 text-[11px] font-normal"
                >
                  <HugeiconsIcon aria-hidden icon={AiVisionRecognitionIcon} className="size-3" />
                  {t("vision")}
                </Badge>
              ) : null}
              {model.displayName && model.name !== title ? (
                <>
                  <span aria-hidden>·</span>
                  <code className="truncate font-mono text-[11px]" title={model.name}>
                    {model.name}
                  </code>
                </>
              ) : null}
            </p>
          </div>
          <div className="relative z-10 flex shrink-0 items-center">
            {canUpdate ? (
              <Switch
                checked={model.enabled}
                disabled={toggle.pending}
                aria-label={t(model.enabled ? "disable" : "enable", {
                  name: rowLabel,
                })}
                onCheckedChange={(enabled) => {
                  const { id, reasoningEfforts, ...fields } = model;
                  void toggle.run(
                    (api) =>
                      api.PUT("/api/agents/models/{id}", {
                        params: { path: { id } },
                        body: {
                          ...fields,
                          ...(reasoningEfforts ? { reasoningEfforts } : {}),
                          enabled,
                        },
                      }),
                    {
                      fallbackError: t("saveFailed"),
                      successMessage: t("updated"),
                      invalidateKeys: INVALIDATE_SCOPES.agentModels,
                    },
                  );
                }}
              />
            ) : (
              <DictBadge variant={model.enabled ? "success" : "secondary"}>
                {common(model.enabled ? "enabled" : "disabled")}
              </DictBadge>
            )}
          </div>
        </div>
        <div className="flex min-h-11 items-center justify-between gap-2 rounded-b-[calc(var(--radius-xl)-1px)] border-t border-border/60 bg-muted/25 px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <ProviderMark id={connection.provider} compact />
            {vendor !== connection.name ? (
              <>
                <span className="truncate font-medium text-foreground/75" title={vendor}>
                  {vendor}
                </span>
                <span aria-hidden>·</span>
              </>
            ) : null}
            <span
              className={`truncate ${vendor === connection.name ? "font-medium text-foreground/75" : ""}`}
              title={connection.name}
            >
              {connection.name}
            </span>
          </div>
          <DataTableRowActions<AgentModel, AgentModel>
            row={model}
            rowLabel={rowLabel}
            triggerLabel={t("actions", { name: rowLabel })}
            className="relative z-10 shrink-0"
            maxInline={1}
            actions={[
              {
                id: "test",
                label: t("test"),
                icon: <HugeiconsIcon aria-hidden icon={PlayCircleIcon} className="size-3.5" />,
                hidden: !canTest,
                onSelect: (model) => setDebugId(model.id),
              },
              {
                id: "connection",
                label: t("editConnection"),
                hidden: !canUpdate,
                inline: false,
                menuIcon: rowActionIcons.resetPassword,
                onSelect: () => setEditingConnection(connection),
              },
              { type: "separator" },
              {
                id: "delete",
                label: common("delete"),
                hidden: !canDelete,
                destructive: true,
                inline: false,
                menuIcon: rowActionIcons.delete,
                onSelect: (model) => {
                  if (query.data)
                    remove.request({ model, released: lastConnectionName(query.data, model) });
                },
              },
            ]}
          />
        </div>
      </article>
    );
  }
  return (
    <AdminPage
      title={t("title")}
      description={t("description")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Can permission={PERMISSIONS.AGENT_SETTING_READ}>
            <Link
              to="/agent/settings"
              className={buttonVariants({ size: "sm", variant: "outline" })}
            >
              <HugeiconsIcon aria-hidden icon={SlidersHorizontalIcon} />
              {t("openSettings")}
            </Link>
          </Can>
          <OllamaSheet />
          <Can permission={PERMISSIONS.AGENT_MODEL_TEST}>
            <Button
              size="sm"
              variant="outline"
              disabled={!initialDebug}
              onClick={() => setDebugId(initialDebug?.model.id ?? null)}
            >
              <HugeiconsIcon aria-hidden icon={PlayCircleIcon} />
              {t("debug.title")}
            </Button>
          </Can>
          <Can permission={PERMISSIONS.AGENT_MODEL_CREATE}>
            <Button size="sm" disabled={!canAdd} onClick={() => setEditor("create")}>
              <HugeiconsIcon aria-hidden icon={Add01Icon} />
              {t("create")}
            </Button>
          </Can>
        </div>
      }
    >
      {query.isError ? (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
      ) : null}
      <Tabs
        value={category}
        onValueChange={(value) => {
          const selected = categories.find((item) => item === value);
          if (selected) setCategory(selected);
        }}
        className="min-w-0 gap-4"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b pb-2">
          <div className="max-w-full min-w-0 overflow-x-auto">
            <TabsList variant="line" aria-label={t("type")} className="px-0">
              {categories.map((key) => (
                <TabsTrigger key={key} value={key} className="gap-1.5 px-2">
                  <HugeiconsIcon aria-hidden icon={key === "all" ? GridViewIcon : typeIcons[key]} />
                  {t(key)}
                  <span className="min-w-5 rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums">
                    {key === "all" ? models.length : (counts.get(key)?.length ?? 0)}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <InputGroup className="h-8 w-full sm:w-60">
            <InputGroupInput
              aria-label={t("search")}
              placeholder={t("searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <InputGroupAddon>
              <HugeiconsIcon aria-hidden icon={Search01Icon} />
            </InputGroupAddon>
            {search ? (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  aria-label={t("clearSearch")}
                  size="icon-xs"
                  onClick={() => setSearch("")}
                >
                  <HugeiconsIcon aria-hidden icon={Cancel01Icon} />
                </InputGroupButton>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
        <TabsContent key={category} value={category}>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3.5">
            {query.isPending
              ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-[114px] rounded-xl" />)
              : null}
            {visible.map(modelCard)}
            {canAdd && !keyword && canCreate ? (
              <Button
                variant="outline"
                className="h-full min-h-[114px] flex-col gap-2 rounded-xl border-dashed bg-muted/10 text-muted-foreground shadow-none hover:border-foreground/35 hover:bg-muted/30 hover:text-foreground"
                onClick={() => setEditor("create")}
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-muted">
                  <HugeiconsIcon aria-hidden icon={Add01Icon} className="size-5" />
                </span>
                {t("addCard")}
              </Button>
            ) : null}
            {query.data && !visible.length && (keyword || !canCreate || !canAdd) ? (
              <div className="col-span-full flex min-h-40 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                {keyword ? t("noResults") : t("empty")}
                {keyword ? (
                  <Button size="sm" variant="outline" onClick={() => setSearch("")}>
                    {t("clearSearch")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </TabsContent>
      </Tabs>
      {canTest && debug && query.data ? (
        <ModelDebugSheet
          models={models}
          selected={debug}
          reasoningEfforts={query.data.reasoningEfforts}
          onSelect={setDebugId}
          onClose={() => setDebugId(null)}
        />
      ) : null}
      {editor && query.data ? (
        <ModelFormSheet
          catalog={query.data}
          initialType={category === "all" ? undefined : category}
          editing={editor === "create" ? undefined : editor}
          onClose={() => setEditor(null)}
        />
      ) : null}
      {editingConnection && query.data ? (
        <ModelConnectionSheet
          connection={editingConnection}
          models={query.data.items.filter((model) => model.connectionId === editingConnection.id)}
          onClose={() => setEditingConnection(null)}
        />
      ) : null}
      <ConfirmActionDialog
        controller={remove}
        title={t("deleteTitle")}
        confirmText={common("deleteConfirm")}
        description={({ model, released }) => {
          const name = model.displayName || model.name;
          return released
            ? t("deleteLast", { name, connection: released })
            : t("deleteDescription", { name });
        }}
        onConfirm={({ model }, run) =>
          run(
            (api) => api.DELETE("/api/agents/models/{id}", { params: { path: { id: model.id } } }),
            {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted"),
              invalidateKeys: INVALIDATE_SCOPES.agentModels,
            },
          )
        }
      />
    </AdminPage>
  );
}
