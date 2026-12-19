import {
  Add01Icon,
  Cancel01Icon,
  GridViewIcon,
  PlayCircleIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { PERMISSIONS } from "@workspace/shared";
import { DataTableRowActions } from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupButton,
} from "@workspace/ui/components/input-group";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Switch } from "@workspace/ui/components/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@workspace/ui/components/tabs";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useHasPermission } from "../../lib/authz";
import { useConfirmAction } from "../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { Can } from "../can";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import { rowActionIcons } from "../row-action-icons";
import { AdminPage } from "../server-data-table";
import {
  type AgentModel,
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

const EMPTY_MODELS: AgentModel[] = [];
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
  const models = query.data?.items ?? EMPTY_MODELS;
  const counts = Map.groupBy(models, (model) => model.type);
  const keyword = search.trim().toLowerCase();
  const visible = models.filter((model) => {
    if (category !== "all" && model.type !== category) return false;
    const connection = connections.get(model.connectionId)!;
    return [model.name, model.displayName, connection.name, providerName(connection.provider)].some(
      (text) => text.toLowerCase().includes(keyword),
    );
  });
  function modelCard(model: AgentModel) {
    const connection = connections.get(model.connectionId)!;
    const title = model.displayName || model.name;
    const vendor = providerName(connection.provider);
    return (
      <article
        key={model.id}
        aria-label={title}
        className="relative flex min-h-28 min-w-0 flex-col justify-center gap-2 rounded-xl border bg-card p-3.5 text-card-foreground transition-colors has-[button]:hover:border-foreground/25"
      >
        {canUpdate ? (
          <Button
            variant="link"
            aria-label={t("editNamed", { name: title })}
            title={title}
            className="absolute inset-0 size-full cursor-pointer rounded-xl"
            onClick={() => setEditor(model)}
          />
        ) : null}
        <div className="flex items-center gap-2.5">
          <span
            className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${typeStyles[model.type]}`}
          >
            <HugeiconsIcon aria-hidden icon={typeIcons[model.type]} className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-semibold" title={title}>
              {title}
            </h3>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="shrink-0">{t(model.type)}</span>
              {model.displayName && model.name !== title ? (
                <>
                  <span aria-hidden>·</span>
                  <code className="truncate" title={model.name}>
                    {model.name}
                  </code>
                </>
              ) : null}
            </p>
          </div>
          <div className="relative flex shrink-0 items-center">
            {canUpdate ? (
              <Switch
                checked={model.enabled}
                disabled={toggle.pending}
                aria-label={t(model.enabled ? "disable" : "enable", {
                  name: title,
                })}
                onCheckedChange={(enabled) => {
                  const { id, ...fields } = model;
                  void toggle.run(
                    (api) =>
                      api.PUT("/api/agents/models/{id}", {
                        params: { path: { id } },
                        body: { ...fields, enabled },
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
        <div className="flex min-h-7 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <ProviderMark id={connection.provider} compact />
            {vendor !== connection.name ? (
              <>
                <span className="truncate" title={vendor}>
                  {vendor}
                </span>
                <span aria-hidden>·</span>
              </>
            ) : null}
            <span className="truncate" title={connection.name}>
              {connection.name}
            </span>
          </div>
          <DataTableRowActions<AgentModel, AgentModel>
            row={model}
            triggerLabel={t("actions", { name: title })}
            className="relative shrink-0"
            maxInline={1}
            actions={[
              {
                id: "test",
                label: t("test"),
                hidden: !canTest,
                onSelect: (model) => setDebugId(model.id),
              },
              {
                id: "connection",
                label: t("editConnection"),
                hidden: !canUpdate || connection.provider === "ollama",
                inline: false,
                menuIcon: rowActionIcons.resetPassword,
                onSelect: (row) => setEditingConnection(connections.get(row.connectionId)!),
              },
              { type: "separator" },
              {
                id: "delete",
                label: common("delete"),
                hidden: !canDelete,
                destructive: true,
                inline: false,
                menuIcon: rowActionIcons.delete,
                onSelect: (model) =>
                  remove.request({ model, released: lastConnectionName(query.data!, model) }),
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
          <OllamaSheet />
          <Can permission={PERMISSIONS.AGENT_MODEL_TEST}>
            <Button
              size="sm"
              variant="outline"
              disabled={!models.length}
              onClick={() =>
                setDebugId((models.find((model) => model.type === category) ?? models[0]!).id)
              }
            >
              <HugeiconsIcon aria-hidden icon={PlayCircleIcon} />
              {t("debug.title")}
            </Button>
          </Can>
          <Can permission={PERMISSIONS.AGENT_MODEL_CREATE}>
            <Button size="sm" disabled={!query.data} onClick={() => setEditor("create")}>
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
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3">
            {query.isPending
              ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)
              : null}
            {visible.map(modelCard)}
            {query.data && !keyword && canCreate ? (
              <Button
                variant="outline"
                className="h-auto min-h-28 flex-col gap-2 rounded-xl border-dashed text-muted-foreground shadow-none hover:border-foreground/40"
                onClick={() => setEditor("create")}
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-muted">
                  <HugeiconsIcon aria-hidden icon={Add01Icon} className="size-5" />
                </span>
                {t("addCard")}
              </Button>
            ) : null}
            {query.data && !visible.length && (keyword || !canCreate) ? (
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
      {canTest && debugId && query.data && models.some((model) => model.id === debugId) ? (
        <ModelDebugSheet
          catalog={query.data}
          modelId={debugId}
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
