import {
  Add01Icon,
  Cancel01Icon,
  FolderLibraryIcon,
  GridViewIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS, validationMessage } from "@tenson/shared";
import { DataTableRowActions } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@tenson/ui/components/input-group";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminFormat } from "../../../lib/i18n/format";
import { Can } from "../../auth/can";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { useAdminForm, useDialogFormAction } from "../../form/admin-form";
import { rowActionIcons } from "../../table/row-action-icons";
import { AdminPage } from "../../table/server-data-table";
import { BoundAgents } from "../shared/bound-agents";
import { KnowledgeDocuments } from "./knowledge-documents";

type Base = ApiComponents["schemas"]["KnowledgeBase"];
type Options = ApiComponents["schemas"]["KnowledgeOptions"];
const empty: Base[] = [];
const statuses = ["all", "ready", "needs_reindex"] as const;

export function KnowledgeConsole({
  impersonated,
  recordNo,
  onOpen,
}: {
  impersonated: boolean;
  recordNo?: string;
  onOpen: (next?: string) => void;
}) {
  const t = useTranslations("agent.knowledge");
  const labels = useTranslations("agent.definitions");
  const common = useTranslations("system.common");
  const { formatNumber } = useAdminFormat();
  const canCreate = useHasPermission(PERMISSIONS.AGENT_KNOWLEDGE_CREATE);
  const update = useHasPermission(PERMISSIONS.AGENT_KNOWLEDGE_UPDATE);
  const remove = useHasPermission(PERMISSIONS.AGENT_KNOWLEDGE_DELETE);
  const [editing, setEditing] = useState<Base | "create" | null>(null);
  const [statusFilter, setStatusFilter] = useState<(typeof statuses)[number]>("all");
  const [search, setSearch] = useState("");
  const list = $api.useQuery("get", "/api/agents/knowledge", {}, { enabled: !impersonated });
  const options = $api.useQuery(
    "get",
    "/api/agents/knowledge/options",
    {},
    { enabled: !impersonated },
  );
  const confirm = useConfirmAction<Base>();
  if (impersonated) {
    return (
      <AdminPage title={t("title")} description={t("subtitle")}>
        <Alert>
          <AlertDescription>{labels("blocked")}</AlertDescription>
        </Alert>
      </AdminPage>
    );
  }
  const active = list.data?.find((row) => String(row.id) === recordNo);
  const notice = (
    <>
      {(list.isError || options.isError) && (
        <QueryErrorAlert
          message={t("loadFailed")}
          onRetry={() => void Promise.all([list.refetch(), options.refetch()])}
        />
      )}
      {options.data && !options.data.knowledgeReady && (
        <Alert>
          <AlertDescription>
            {t("notReady")}{" "}
            <Can permission={PERMISSIONS.AGENT_SETTING_READ}>
              <Link
                to="/agent/settings"
                search={{ group: "scenes" }}
                className="font-medium text-foreground"
              >
                {t("openScenes")}
              </Link>
            </Can>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
  const sheet = editing && options.data && (
    <KnowledgeSheet
      editing={editing === "create" ? null : editing}
      options={options.data}
      close={() => setEditing(null)}
    />
  );
  if (active) {
    return (
      <>
        <KnowledgeDocuments
          base={active}
          options={options.data}
          notice={notice}
          onEdit={update && options.data ? () => setEditing(active) : undefined}
          back={() => onOpen()}
        />
        {sheet}
      </>
    );
  }

  const items = list.data ?? empty;
  const departments = new Map(options.data?.departments.map((d) => [d.id, d.name]));
  const byStatus = Map.groupBy(items, (item) => item.status);
  const keyword = search.trim().toLowerCase();
  const filtered = Boolean(keyword) || statusFilter !== "all";
  const visible = items.filter((item) => {
    if (statusFilter !== "all" && item.status !== statusFilter) return false;
    if (!keyword) return true;
    return [item.name, item.description, departments.get(item.deptId)].some((text) =>
      text?.toLowerCase().includes(keyword),
    );
  });

  function knowledgeCard(item: Base) {
    const rowLabel = `${item.name} (#${item.id})`;
    const deptName = departments.get(item.deptId);
    const description = item.description.trim();
    const roleIds = item.allowedRoleIds;
    const roleNames = options.data?.roles
      .filter((role) => roleIds.includes(role.id))
      .map((role) => role.name);
    const roleText = !roleIds.length
      ? labels("all")
      : roleIds.length === 1 && roleNames?.length
        ? roleNames[0]
        : labels("roleCount", { count: roleIds.length });

    return (
      <article
        key={item.id}
        aria-label={item.name}
        className="group relative flex min-w-0 flex-col rounded-xl border bg-card text-card-foreground shadow-xs transition-[border-color,box-shadow,background-color] hover:border-foreground/25 hover:shadow-sm motion-reduce:transition-none"
      >
        <Button
          variant="link"
          aria-label={t("openDocuments", { name: rowLabel })}
          title={item.name}
          className="absolute inset-0 size-full cursor-pointer rounded-xl"
          onClick={() => onOpen(String(item.id))}
        />
        <div className="flex flex-1 flex-col gap-3 p-4 pb-3.5">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <HugeiconsIcon aria-hidden icon={FolderLibraryIcon} className="size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <h3
                className="truncate text-sm leading-snug font-semibold tracking-[-0.01em]"
                title={item.name}
              >
                {item.name}
              </h3>
              {deptName ? (
                <p className="mt-0.5 truncate text-xs text-muted-foreground" title={deptName}>
                  {deptName}
                </p>
              ) : null}
            </div>
            <DictBadge
              variant={item.status === "ready" ? "success" : "warning"}
              className="shrink-0"
            >
              {t(item.status)}
            </DictBadge>
          </div>

          <div>
            {description ? (
              <p
                className="line-clamp-2 text-xs leading-relaxed text-muted-foreground"
                title={description}
              >
                {description}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground/60">{labels("noDescription")}</p>
            )}
          </div>

          <div className="mt-auto flex flex-wrap items-center gap-1.5">
            {item.documentCount === 0 ? (
              <span className="text-xs text-muted-foreground/70">{t("statEmptyDocuments")}</span>
            ) : (
              <>
                <Badge
                  variant="secondary"
                  className="h-5 rounded-md px-1.5 text-[11px] font-normal tabular-nums"
                >
                  {t("statDocuments", { count: formatNumber(item.documentCount) })}
                </Badge>
                <Badge
                  variant="secondary"
                  className={
                    item.chunkCount > 0
                      ? "h-5 rounded-md px-1.5 text-[11px] font-normal tabular-nums"
                      : "h-5 rounded-md px-1.5 text-[11px] font-normal text-muted-foreground"
                  }
                >
                  {item.chunkCount > 0
                    ? t("statChunks", { count: formatNumber(item.chunkCount) })
                    : t("statNoChunks")}
                </Badge>
              </>
            )}
            <Badge
              variant="secondary"
              className="h-5 max-w-full rounded-md px-1.5 text-[11px] font-normal"
              title={roleNames?.join(", ")}
            >
              <span className="truncate">{roleText}</span>
            </Badge>
          </div>
        </div>

        <div className="flex min-h-11 items-center justify-between gap-2 rounded-b-[calc(var(--radius-xl)-1px)] border-t border-border/60 bg-muted/25 px-4 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <BoundAgents agents={item.boundAgents} />
          </div>
          <DataTableRowActions<Base, Base>
            row={item}
            rowLabel={rowLabel}
            className="relative z-10 shrink-0"
            maxInline={1}
            actions={[
              {
                id: "edit",
                label: common("edit"),
                hidden: !update || !options.data,
                onSelect: (target) => setEditing(target),
              },
              {
                id: "delete",
                menuIcon: rowActionIcons.delete,
                label: common("delete"),
                destructive: true,
                inline: false,
                hidden: !remove,
                onSelect: (target) => confirm.request(target),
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
      description={t("subtitle")}
      actions={
        <Can permission={PERMISSIONS.AGENT_KNOWLEDGE_CREATE}>
          <Button size="sm" disabled={!options.data} onClick={() => setEditing("create")}>
            <HugeiconsIcon aria-hidden icon={Add01Icon} />
            {t("create")}
          </Button>
        </Can>
      }
    >
      {notice}
      <Tabs
        value={statusFilter}
        onValueChange={(value) => {
          const selected = statuses.find((item) => item === value);
          if (selected) setStatusFilter(selected);
        }}
        className="min-w-0 gap-4"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b pb-2">
          <div className="max-w-full min-w-0 overflow-x-auto">
            <TabsList variant="line" aria-label={common("status")} className="px-0">
              {statuses.map((key) => {
                const count = key === "all" ? items.length : (byStatus.get(key)?.length ?? 0);
                const label = key === "all" ? labels("filterAll") : t(key);
                return (
                  <TabsTrigger key={key} value={key} className="gap-1.5 px-2">
                    {key === "all" ? (
                      <HugeiconsIcon aria-hidden icon={GridViewIcon} />
                    ) : (
                      <span
                        aria-hidden
                        className={`size-1.5 rounded-full ${
                          key === "ready" ? "bg-emerald-500" : "bg-amber-500"
                        }`}
                      />
                    )}
                    {label}
                    <span className="min-w-5 rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums">
                      {formatNumber(count)}
                    </span>
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </div>
          <InputGroup className="h-8 w-full sm:w-60">
            <InputGroupInput
              aria-label={t("search")}
              placeholder={t("search")}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <InputGroupAddon>
              <HugeiconsIcon aria-hidden icon={Search01Icon} />
            </InputGroupAddon>
            {search ? (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  aria-label={labels("clearSearch")}
                  size="icon-xs"
                  onClick={() => setSearch("")}
                >
                  <HugeiconsIcon aria-hidden icon={Cancel01Icon} />
                </InputGroupButton>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
        <TabsContent key={statusFilter} value={statusFilter}>
          <div
            aria-busy={list.isPending}
            className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] gap-3.5"
          >
            {list.isPending
              ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-[172px] rounded-xl" />)
              : null}
            {visible.map(knowledgeCard)}
            {list.data && !filtered && canCreate ? (
              <Button
                variant="outline"
                disabled={!options.data}
                className="h-full min-h-[172px] flex-col gap-2 rounded-xl border-dashed bg-muted/10 text-muted-foreground shadow-none hover:border-foreground/35 hover:bg-muted/30 hover:text-foreground"
                onClick={() => setEditing("create")}
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-muted">
                  <HugeiconsIcon aria-hidden icon={Add01Icon} className="size-5" />
                </span>
                {t("addCard")}
              </Button>
            ) : null}
            {list.data && !visible.length && (filtered || !canCreate) ? (
              <div className="col-span-full flex min-h-40 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                {filtered ? t("noResults") : t("empty")}
                {filtered ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSearch("");
                      setStatusFilter("all");
                    }}
                  >
                    {keyword && statusFilter === "all"
                      ? labels("clearSearch")
                      : labels("resetFilters")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </TabsContent>
      </Tabs>
      {sheet}
      <ConfirmActionDialog
        controller={confirm}
        title={t("deleteTitle")}
        description={(item) => t("deleteBase", { name: item.name })}
        confirmText={common("deleteConfirm")}
        onConfirm={(item, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/knowledge/{id}", { params: { path: { id: item.id } } }),
            { fallbackError: t("failedAction"), invalidateKeys: INVALIDATE_SCOPES.knowledge },
          )
        }
      />
    </AdminPage>
  );
}

function KnowledgeSheet({
  editing,
  options,
  close,
}: {
  editing: Base | null;
  options: Options;
  close: () => void;
}) {
  const t = useTranslations("agent.knowledge");
  const labels = useTranslations("agent.definitions");
  const common = useTranslations("system.common");
  const action = useDialogFormAction(close);
  const form = useAdminForm({
    defaultValues: {
      name: editing?.name ?? "",
      description: editing?.description ?? "",
      deptId: editing?.deptId ?? 0,
      allowedRoleIds: editing?.allowedRoleIds ?? [],
    },
    onSubmit: async ({ value: body }) => {
      const config = {
        fallbackError: t("failedAction"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.knowledge,
      };
      if (editing)
        await action.run(
          (api) =>
            api.PUT("/api/agents/knowledge/{id}", { params: { path: { id: editing.id } }, body }),
          config,
        );
      else await action.run((api) => api.POST("/api/agents/knowledge", { body }), config);
    },
  });
  return (
    <form.AppForm>
      <form.Sheet
        title={t(editing ? "edit" : "create")}
        onClose={close}
        submitLabel={common("save")}
      >
        <div className="space-y-4">
          <form.AppField
            name="name"
            validators={{
              onChange: z.string().trim().min(1, validationMessage("validation.nameRequired")),
            }}
          >
            {(f) => (
              <f.Text
                label={t("name")}
                placeholder={t("namePlaceholder")}
                required
                maxLength={128}
              />
            )}
          </form.AppField>
          <form.AppField name="description">
            {(f) => (
              <f.Textarea
                label={labels("description")}
                placeholder={t("descriptionPlaceholder")}
                rows={2}
                maxLength={1024}
              />
            )}
          </form.AppField>
          <form.AppField
            name="deptId"
            validators={{
              onChange: z.int().positive(validationMessage("validation.departmentRequired")),
            }}
          >
            {(f) => (
              <f.Select
                label={t("dept")}
                placeholder={t("deptPlaceholder")}
                required
                disabled={options.departments.length === 0}
                value={f.state.value ? String(f.state.value) : null}
                items={options.departments.map((d) => ({ value: String(d.id), label: d.name }))}
                onValueChange={(v) => f.handleChange(Number(v))}
              />
            )}
          </form.AppField>
          {options.roles.length > 0 ? (
            <form.AppField name="allowedRoleIds">
              {(f) => (
                <f.CheckboxGroup
                  label={labels("roles")}
                  description={t("roleHint")}
                  items={options.roles.map((r) => ({ value: r.id, label: r.name }))}
                />
              )}
            </form.AppField>
          ) : (
            <div className="space-y-1">
              <span className="text-sm font-medium">{labels("roles")}</span>
              <p className="text-xs text-muted-foreground">{t("roleHint")}</p>
            </div>
          )}
        </div>
      </form.Sheet>
    </form.AppForm>
  );
}
