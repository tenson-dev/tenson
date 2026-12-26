import { ArrowMoveDownRightIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import { createFileRoute } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { getPermissionCatalog, PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { AsyncCombobox, type AsyncComboboxLoadContext } from "@tenson/ui/blocks/async-combobox";
import type { DeptTreeNode } from "@tenson/ui/blocks/dept-tree-select";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { Field, FieldLabel } from "@tenson/ui/components/field";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { type ReactNode, useMemo } from "react";
import { useTranslations } from "use-intl";

import { QueryErrorAlert } from "../../../components/feedback/query-error-alert";
import { useAdminForm } from "../../../components/form/admin-form";
import { useDepartmentTree } from "../../../components/table/department-filter-sidebar";
import { AdminPage } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { ApiHttpError } from "../../../lib/api/api-error";
import { $api, apiFetchClient } from "../../../lib/api/client";
import { requirePermission } from "../../../lib/auth/authz";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { isDemoModulesEnabled } from "../../../lib/runtime/demo-modules";

export const Route = createFileRoute("/_dashboard/system/access-diagnostics")({
  validateSearch: (search: Record<string, unknown>): { userId?: string } =>
    typeof search.userId === "string" && search.userId.trim()
      ? { userId: search.userId.trim() }
      : {},
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.diagnosis.title") }],
  }),
  component: AccessDiagnosticsPage,
});

type Diagnosis = ApiComponents["schemas"]["AccessDiagnosis"];
function userOption(user: Diagnosis["user"]) {
  return { value: user.id, label: `${user.name} (@${user.username})` };
}
async function loadUsers(keyword: string, { signal }: AsyncComboboxLoadContext) {
  const { data, error, response } = await apiFetchClient.GET("/api/authz/diagnosis/users", {
    params: { query: { keyword } },
    signal,
  });
  if (error) throw ApiHttpError.fromPayload(response, error);
  return data.items.map(userOption);
}

function AccessDiagnosticsPage() {
  const t = useTranslations("system.diagnosis");
  const { userId } = Route.useSearch();
  const navigate = Route.useNavigate();
  const summary = $api.useQuery(
    "get",
    "/api/authz/diagnosis",
    { params: { query: { targetUserId: userId ?? "" } } },
    { enabled: Boolean(userId), retry: false, staleTime: 0, gcTime: 0 },
  );
  return (
    <AdminPage title={t("title")} description={t("description")}>
      <Field className="max-w-md">
        <FieldLabel htmlFor="diagnosis-user" required>
          {t("target")}
        </FieldLabel>
        <AsyncCombobox
          id="diagnosis-user"
          immediate
          required
          placeholder={t("search")}
          loadOptions={loadUsers}
          initialOptions={summary.data ? [userOption(summary.data.user)] : []}
          value={userId ?? null}
          onValueChange={(next) => void navigate({ search: next ? { userId: next } : {} })}
        />
      </Field>
      {userId &&
        (summary.isError ? (
          <QueryErrorAlert message={t("loadFailed")} onRetry={() => void summary.refetch()} />
        ) : summary.data ? (
          <DiagnosisWorkspace
            key={userId}
            summary={summary.data}
            refresh={() => void summary.refetch()}
            pending={summary.isFetching}
          />
        ) : (
          <DiagnosisPageSkeleton label={t("loading")} />
        ))}
    </AdminPage>
  );
}

function DiagnosisResultsSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy="true" className="space-y-4">
      <output className="sr-only">{label}</output>
      <div className="flex flex-wrap items-center gap-2.5 rounded-xl border bg-card px-4 py-3">
        <Skeleton className="h-5 w-18 rounded-full" />
        <Skeleton className="h-5 w-16 rounded-full" />
        <Skeleton className="ms-auto h-8 w-20 rounded-md" />
      </div>
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-3.5 w-48" />
          <div className="space-y-3 pt-2">
            <div className="flex items-center gap-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
          </div>
          <div className="space-y-1.5 border-t pt-3">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3.5 w-44" />
          </div>
        </section>
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <div className="flex items-center justify-between">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-4 w-8" />
          </div>
          <div className="divide-y">
            {Array.from({ length: 5 }, (_, index) => (
              <div key={index} className="space-y-2 py-2.5">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-3.5 w-36" />
                  <Skeleton className="h-5 w-14 rounded-full" />
                </div>
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function DiagnosisPageSkeleton({ label }: { label: string }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="space-y-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        ))}
      </div>
      <DiagnosisResultsSkeleton label={label} />
    </div>
  );
}

const VERDICT_BADGE_STYLES = {
  allowed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  conditional: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  denied: "",
} as const;

function verdictBadgeProps(verdict: Diagnosis["verdict"]) {
  return verdict === "denied"
    ? { variant: "destructive" as const, className: undefined }
    : { variant: "outline" as const, className: VERDICT_BADGE_STYLES[verdict] };
}

function buildPermissionOptions(
  includeDemoModules: boolean,
  labels: (code: PermissionCode) => string,
) {
  const catalog = getPermissionCatalog({ includeDemoModules });
  const childrenByParent = new Map<string | null, (typeof catalog)[number][]>();
  for (const entry of catalog) {
    const list = childrenByParent.get(entry.parentCode) ?? [];
    list.push(entry);
    childrenByParent.set(entry.parentCode, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  }

  const items: {
    value: PermissionCode;
    label: string;
    group: string;
    content: ReactNode;
  }[] = [];

  function visit(entry: (typeof catalog)[number], group: string, depth: number) {
    const name = labels(entry.code);
    items.push({
      value: entry.code,
      label: `${name} · ${entry.code}`,
      group,
      content: (
        <span
          className="flex min-w-0 flex-col"
          style={depth > 0 ? { paddingInlineStart: depth * 12 } : undefined}
        >
          <span className="truncate font-medium">{name}</span>
          <code className="truncate text-xs font-normal text-muted-foreground">{entry.code}</code>
        </span>
      ),
    });
    for (const child of childrenByParent.get(entry.code) ?? []) {
      visit(child, group, depth + 1);
    }
  }

  for (const root of childrenByParent.get(null) ?? []) {
    visit(root, labels(root.code), 0);
  }
  return items;
}

function flattenDepartmentOptions(nodes: readonly DeptTreeNode[], depth = 0) {
  const items: { value: string; label: string; content?: ReactNode }[] = [];
  for (const node of nodes) {
    items.push({
      value: String(node.id),
      label: node.name,
      content:
        depth > 0 ? (
          <span
            className="flex min-w-0 items-center gap-1.5"
            style={{ paddingInlineStart: (depth - 1) * 12 }}
          >
            <HugeiconsIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground/60 rtl:-scale-x-100"
              icon={ArrowMoveDownRightIcon}
              strokeWidth={1.8}
            />
            <span className="truncate">{node.name}</span>
          </span>
        ) : undefined,
    });
    if (node.children?.length) {
      items.push(...flattenDepartmentOptions(node.children, depth + 1));
    }
  }
  return items;
}

function DiagnosisWorkspace({
  summary,
  refresh,
  pending,
}: {
  summary: Diagnosis;
  refresh: () => void;
  pending: boolean;
}) {
  const t = useTranslations("system.diagnosis");
  const system = useTranslations("system");
  const labels = useTranslations("permissions");
  const credentials = useTranslations("credentials");
  const date = useAdminDateTime();
  const { tree: deptTree, query } = useDepartmentTree();
  const form = useAdminForm({
    defaultValues: {
      permissionCode: null as string | null,
      targetDeptId: null as string | null,
      createdByUserId: null as string | null,
      apiKeyId: null as string | null,
    },
  });
  const filters = useSelector(form.store, (state) => state.values);
  const hasSimulationTarget = Boolean(
    filters.permissionCode || filters.targetDeptId || filters.createdByUserId,
  );
  const checking = hasSimulationTarget || Boolean(filters.apiKeyId);
  const result = $api.useQuery(
    "get",
    "/api/authz/diagnosis",
    {
      params: {
        query: {
          targetUserId: summary.user.id,
          permissionCode: filters.permissionCode ?? undefined,
          targetDeptId: filters.targetDeptId ? Number(filters.targetDeptId) : undefined,
          createdByUserId: filters.createdByUserId ?? undefined,
          apiKeyId: filters.apiKeyId ?? undefined,
        },
      },
    },
    {
      enabled: checking,
      retry: false,
      staleTime: 0,
      gcTime: 0,
      placeholderData: (previousData) => previousData,
    },
  );
  const data = checking ? (result.data ?? summary) : summary;
  const verdictReady = !checking || Boolean(result.data);
  const busy = checking ? result.isFetching : pending;
  const demoModules = isDemoModulesEnabled();
  const permissionOptions = useMemo(
    () => buildPermissionOptions(demoModules, labels),
    [demoModules, labels],
  );
  const departmentOptions = useMemo(() => flattenDepartmentOptions(deptTree), [deptTree]);
  const hasApiKeys = summary.apiKeys.length > 0;
  return (
    <div className="space-y-4">
      {query.isError && (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
      )}
      <form.AppForm>
        <div
          className={
            hasApiKeys
              ? "grid items-end gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2 xl:grid-cols-4"
              : "grid items-end gap-4 rounded-xl border bg-card p-4 sm:grid-cols-3"
          }
        >
          <form.AppField name="permissionCode">
            {(field) => (
              <field.Combobox
                contentClassName="min-w-80"
                label={t("permission")}
                placeholder={t("permissionPlaceholder")}
                items={permissionOptions}
              />
            )}
          </form.AppField>
          <form.AppField name="targetDeptId">
            {(field) => (
              <field.Combobox
                label={t("department")}
                placeholder={t("departmentPlaceholder")}
                items={departmentOptions}
              />
            )}
          </form.AppField>
          <form.AppField name="createdByUserId">
            {(field) => (
              <field.AsyncCombobox
                label={t("creator")}
                immediate
                initialOptions={[userOption(summary.user)]}
                loadOptions={loadUsers}
                placeholder={t("search")}
              />
            )}
          </form.AppField>
          {hasApiKeys && (
            <form.AppField name="apiKeyId">
              {(field) => (
                <field.Combobox
                  label={t("apiKey")}
                  placeholder={t("apiKeyPlaceholder")}
                  items={summary.apiKeys.map((key) => ({
                    value: key.id,
                    label: `${key.name} · ${key.prefix} · ${date(key.expiresAt)}`,
                  }))}
                />
              )}
            </form.AppField>
          )}
        </div>
      </form.AppForm>
      {checking && result.isError ? (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void result.refetch()} />
      ) : (
        <div
          aria-busy={busy || undefined}
          className={busy ? "space-y-4 opacity-70 transition-opacity" : "space-y-4"}
        >
          <div className="flex flex-wrap items-center gap-2.5 rounded-xl border bg-card px-4 py-3">
            <Badge
              variant={data.user.banned ? "destructive" : "outline"}
              className={data.user.banned ? undefined : VERDICT_BADGE_STYLES.allowed}
            >
              {t(data.user.banned ? "accountDisabled" : "accountActive")}
            </Badge>
            {data.isSuperAdmin && <Badge variant="secondary">{system("roles.superAdmin")}</Badge>}
            {data.user.serviceAccount && (
              <Badge variant="outline">{credentials("serviceAccount")}</Badge>
            )}
            {filters.apiKeyId && <Badge variant="secondary">{t("apiKeyActive")}</Badge>}
            {hasSimulationTarget &&
              (verdictReady ? (
                <output className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge {...verdictBadgeProps(data.verdict)}>{t(data.verdict)}</Badge>
                  {t(data.reason)}
                </output>
              ) : (
                <div className="flex items-center gap-2">
                  <Skeleton className="h-5 w-14 rounded-full" />
                  <Skeleton className="h-4 w-36" />
                </div>
              ))}
            <div className="ms-auto flex items-center gap-2">
              {checking && (
                <Button type="button" variant="ghost" size="sm" onClick={() => form.reset()}>
                  {t("reset")}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => (checking ? void result.refetch() : refresh())}
              >
                {busy ? t("loading") : t("refresh")}
              </Button>
            </div>
          </div>
          <DiagnosisDetails data={data} permissionCode={filters.permissionCode} />
        </div>
      )}
    </div>
  );
}

function DiagnosisDetails({
  data,
  permissionCode,
}: {
  data: Diagnosis;
  permissionCode: string | null;
}) {
  const t = useTranslations("system.diagnosis");
  const system = useTranslations("system");
  const scope = useTranslations("dataScopes");
  const labels = useTranslations("permissions");
  const roles = new Map(data.roles.map((role) => [role.id, role]));
  const rules = new Map(data.dataScopes.map((rule) => [rule.roleId, rule]));
  const permissions = permissionCode
    ? data.permissions.filter((item) => item.code === permissionCode)
    : data.permissions;
  return (
    <div className="grid items-stretch gap-4 lg:grid-cols-2">
      <section className="flex min-w-0 flex-col space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-medium">
          {system("users.roles")} · {system("roles.scope")}
        </h2>
        <p className="text-xs text-muted-foreground">{t("ruleUnion")}</p>
        <ScrollArea className="max-h-80">
          <ul className="divide-y text-sm">
            {!data.roles.length && (
              <li className="py-2 text-muted-foreground">{system("users.noRoles")}</li>
            )}
            {data.roles.map((role) => {
              const rule = rules.get(role.id);
              return (
                <li key={role.id} className="flex flex-wrap items-center gap-2 py-2 pe-3">
                  <span className="font-medium">{role.name}</span>
                  <span className="text-muted-foreground">{scope(role.dataScope)}</span>
                  {role.inactiveReason ? (
                    <Badge variant="secondary">{t(role.inactiveReason)}</Badge>
                  ) : (
                    <Badge variant="outline">{system("common.enabled")}</Badge>
                  )}
                  {rule?.verdict && (
                    <Badge {...verdictBadgeProps(rule.verdict)}>{t(rule.verdict)}</Badge>
                  )}
                  {rule?.reason && (
                    <span className="basis-full text-xs text-muted-foreground">
                      {t(rule.reason)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </ScrollArea>
        <div className="space-y-1 border-t pt-3">
          <p className="text-sm">
            {data.hiddenDepartmentCount > 0
              ? t("coverage", {
                  visible: data.visibleDepartmentCount,
                  hidden: data.hiddenDepartmentCount,
                })
              : t("coverageVisibleOnly", { visible: data.visibleDepartmentCount })}
          </p>
          {data.departmentPreview.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t("preview")} · {data.departmentPreview.map((dept) => dept.name).join(" / ")}
            </p>
          )}
        </div>
      </section>
      <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-medium">{t("sources")}</h2>
          <span className="text-xs text-muted-foreground tabular-nums">{permissions.length}</span>
        </div>
        <ScrollArea className="max-h-[50dvh]">
          <ul className="divide-y text-sm">
            {!permissions.length && <li className="py-2 text-muted-foreground">{t("noGrants")}</li>}
            {permissions.map((item) => (
              <li key={item.code} className="space-y-1.5 py-2.5 pe-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{labels(item.code as PermissionCode)}</span>
                  <code className="text-xs break-all text-muted-foreground">{item.code}</code>
                  <Badge
                    variant={item.effective ? "outline" : "secondary"}
                    className={item.effective ? VERDICT_BADGE_STYLES.allowed : undefined}
                  >
                    {t(
                      item.effective
                        ? "effective"
                        : item.excludedByApiKey
                          ? "excluded"
                          : "inactive",
                    )}
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-1">
                  {[...item.sourceRoleIds, ...item.disabledRoleIds].map((id) => (
                    <Badge key={id} variant="outline">
                      {roles.get(id)?.name}
                      {item.disabledRoleIds.includes(id) ? " · " + system("common.disabled") : ""}
                    </Badge>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </ScrollArea>
      </section>
    </div>
  );
}
