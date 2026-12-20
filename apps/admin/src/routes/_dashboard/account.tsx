import {
  AiBrain01Icon,
  Key02Icon,
  LaptopIcon,
  Link01Icon,
  Shield01Icon,
  SlidersHorizontalIcon,
  User02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Card, CardContent } from "@tenson/ui/components/card";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

import { AgentMemoriesPanel } from "../../components/account/agent-memories-panel";
import { ApiKeysPanel } from "../../components/account/api-keys-panel";
import { ChangePasswordPanel } from "../../components/account/change-password";
import {
  ExternalIdentitiesPanel,
  useIdentityAccount,
} from "../../components/account/external-identities";
import { LoginDevicesPanel } from "../../components/account/login-devices";
import { McpAuthorizationsPanel } from "../../components/account/mcp-authorizations-panel";
import { MfaSecurityPanel } from "../../components/account/mfa-security-panel";
import { PreferencesPanel } from "../../components/account/preferences";
import { ProfilePanel } from "../../components/account/profile";
import { AdminPage } from "../../components/server-data-table";
import { useConfirmLeave } from "../../components/unsaved-changes";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { $api } from "../../lib/api";
import type { DashboardSession } from "../../lib/auth-bootstrap";
import { useHasPermission } from "../../lib/authz";
import { useAdminDateTime } from "../../lib/date";

type AccountTab =
  | "profile"
  | "security"
  | "devices"
  | "tokens"
  | "preferences"
  | "memories"
  | "mcp";

function normalizeAccountTab(raw: unknown): AccountTab | undefined {
  if (
    raw === "profile" ||
    raw === "security" ||
    raw === "devices" ||
    raw === "tokens" ||
    raw === "preferences" ||
    raw === "mcp" ||
    raw === "memories"
  ) {
    return raw;
  }
  // Keep legacy URL params (e.g. OIDC callback ?tab=credentials) routed to Security.
  if (raw === "credentials" || raw === "mfa" || raw === "password") {
    return "security";
  }
  return undefined;
}

export const Route = createFileRoute("/_dashboard/account")({
  validateSearch: (search: Record<string, unknown>): { tab?: AccountTab } => {
    const tab = normalizeAccountTab(search.tab);
    return tab ? { tab } : {};
  },
  staticData: { breadcrumb: "shell.account" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "account.title") }],
  }),
  component: AccountPage,
});

function getInitials(name: string, username: string) {
  const source = name.trim() || username.trim();
  return Array.from(source).slice(0, 2).join("").toUpperCase() || "U";
}

function AccountSummaryBanner({
  profile,
  readOnly,
}: {
  profile: DashboardSession;
  readOnly: boolean;
}) {
  const t = useTranslations("account");
  const formatDateTime = useAdminDateTime();
  const initials = getInitials(profile.name, profile.username);

  return (
    <Card className="py-0">
      <CardContent className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <div
            aria-hidden="true"
            className="flex size-12 shrink-0 items-center justify-center rounded-full border bg-primary/10 text-base font-semibold text-primary"
          >
            {initials}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-semibold">{profile.name}</h2>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                @{profile.username}
              </code>
              {readOnly ? <DictBadge variant="warning">{t("impersonatingBadge")}</DictBadge> : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
              <span className="truncate">{profile.email}</span>
              {profile.departmentName ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{profile.departmentName}</span>
                </>
              ) : null}
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {t("createdAt")} {formatDateTime(profile.createdAt)}
              </span>
            </div>
          </div>
        </div>
        {profile.roleNames.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {profile.roleNames.map((roleName) => (
              <Badge key={roleName} variant="secondary">
                {roleName}
              </Badge>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function SecurityOverviewStrip({
  hasPassword,
  mfaEnabled,
  linkedSsoCount,
  loading,
}: {
  hasPassword?: boolean;
  mfaEnabled?: boolean;
  linkedSsoCount?: number;
  loading: boolean;
}) {
  const t = useTranslations("account");

  return (
    <section aria-label={t("securityOverview")} className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-xl border bg-card px-4 py-3">
        <p className="text-xs text-muted-foreground">{t("securityPasswordStatus")}</p>
        <div className="mt-1.5">
          {loading ? (
            <Skeleton className="h-5 w-20" />
          ) : (
            <DictBadge variant={hasPassword ? "success" : "info"}>
              {hasPassword ? t("securityPasswordSet") : t("securityPasswordUnset")}
            </DictBadge>
          )}
        </div>
      </div>

      <div className="rounded-xl border bg-card px-4 py-3">
        <p className="text-xs text-muted-foreground">{t("securityMfaStatus")}</p>
        <div className="mt-1.5">
          {loading ? (
            <Skeleton className="h-5 w-20" />
          ) : (
            <DictBadge variant={mfaEnabled ? "success" : "warning"}>
              {mfaEnabled ? t("securityMfaProtected") : t("securityMfaNotProtected")}
            </DictBadge>
          )}
        </div>
      </div>

      <div className="rounded-xl border bg-card px-4 py-3">
        <p className="text-xs text-muted-foreground">{t("securitySsoStatus")}</p>
        <div className="mt-1.5">
          {loading ? (
            <Skeleton className="h-5 w-24" />
          ) : (
            <span className="text-sm font-medium tabular-nums">
              {t("securitySsoCount", { count: linkedSsoCount ?? 0 })}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function SecuritySection({
  readOnly,
  passwordMinLength,
}: {
  readOnly: boolean;
  passwordMinLength: number;
}) {
  const identityQuery = useIdentityAccount(!readOnly);
  const mfaQuery = useQuery({
    ...$api.queryOptions("get", "/api/me/mfa"),
    enabled: !readOnly,
  });

  const enabledSsoCount =
    identityQuery.data?.identities.filter((identity) => identity.enabled).length ?? 0;

  return (
    <div className="space-y-5">
      {!readOnly ? (
        <SecurityOverviewStrip
          hasPassword={identityQuery.data?.hasPassword}
          linkedSsoCount={enabledSsoCount}
          loading={identityQuery.isPending || mfaQuery.isPending}
          mfaEnabled={mfaQuery.data?.mfaEnabled}
        />
      ) : null}
      <ChangePasswordPanel
        hasPassword={identityQuery.data?.hasPassword ?? true}
        passwordMinLength={passwordMinLength}
        readOnly={readOnly}
      />
      <MfaSecurityPanel readOnly={readOnly} />
      {!readOnly ? <ExternalIdentitiesPanel /> : null}
    </div>
  );
}

interface NavItem {
  id: AccountTab;
  label: string;
  icon: IconSvgElement;
}

export function AccountView({
  session,
  publicSettings,
  searchTab,
  onSelectTab,
}: {
  session: DashboardSession;
  publicSettings: { passwordMinLength: number };
  searchTab?: AccountTab;
  onSelectTab: (next: AccountTab) => void;
}) {
  const t = useTranslations("account");
  const preferences = useTranslations("preferences");
  const readOnly = session.impersonatedBy !== null;
  const hasChatPermission = useHasPermission(PERMISSIONS.AGENT_CHAT);
  const hasMcpTest = useHasPermission(PERMISSIONS.AGENT_MCP_TEST);
  const mcp = useTranslations("agent.mcp");
  const canManageMcp = !readOnly && (hasChatPermission || hasMcpTest);
  const canManageMemories = !readOnly && hasChatPermission;
  const authConfig = $api.useQuery(
    "get",
    "/api/auth-config",
    {},
    { enabled: canManageMcp, staleTime: 60_000 },
  );
  const showMcp = canManageMcp && authConfig.data?.aiEnabled === true;
  const showMemories = canManageMemories && authConfig.data?.aiEnabled === true;

  const activeTab: AccountTab =
    searchTab &&
    !(searchTab === "mcp" && !showMcp && !(canManageMcp && authConfig.isPending)) &&
    !(readOnly && searchTab === "tokens") &&
    !(searchTab === "memories" && !showMemories && !(canManageMemories && authConfig.isPending))
      ? searchTab
      : "profile";

  const navItems: NavItem[] = [
    { id: "profile", label: t("profile"), icon: User02Icon },
    { id: "security", label: t("security"), icon: Shield01Icon },
    { id: "devices", label: t("devices"), icon: LaptopIcon },
    ...(!readOnly ? [{ id: "tokens" as const, label: t("tokens"), icon: Key02Icon }] : []),
    { id: "preferences", label: preferences("title"), icon: SlidersHorizontalIcon },
    ...(showMcp ? [{ id: "mcp" as const, label: mcp("accountTitle"), icon: Link01Icon }] : []),
    ...(showMemories
      ? [{ id: "memories" as const, label: t("memories"), icon: AiBrain01Icon }]
      : []),
  ];

  const selectTab = (next: AccountTab) => {
    if (next === activeTab) return;
    onSelectTab(next);
  };

  return (
    <AdminPage title={t("title")}>
      {readOnly ? (
        <Alert>
          <AlertDescription>
            <p>{preferences("impersonationNotice")}</p>
            <p>{preferences("localOnlyNotice")}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      <AccountSummaryBanner profile={session} readOnly={readOnly} />

      <div className="grid items-start gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <nav
          aria-label={t("settings")}
          className="flex gap-1.5 overflow-x-auto pb-1 lg:sticky lg:top-6 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0"
        >
          {navItems.map(({ id, label, icon }) => {
            const active = id === activeTab;
            return (
              <button
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-start text-sm font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  active
                    ? "bg-muted text-foreground shadow-2xs"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
                key={id}
                onClick={() => selectTab(id)}
                type="button"
              >
                <HugeiconsIcon
                  aria-hidden="true"
                  className={cn(
                    "size-4 shrink-0",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                  icon={icon}
                />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="max-w-3xl min-w-0 space-y-5">
          {activeTab === "profile" ? <ProfilePanel profile={session} readOnly={readOnly} /> : null}
          {activeTab === "security" ? (
            <SecuritySection
              passwordMinLength={publicSettings.passwordMinLength}
              readOnly={readOnly}
            />
          ) : null}
          {activeTab === "devices" ? <LoginDevicesPanel readOnly={readOnly} /> : null}
          {activeTab === "tokens" && !readOnly ? <ApiKeysPanel /> : null}
          {activeTab === "preferences" ? <PreferencesPanel /> : null}
          {activeTab === "mcp" && showMcp ? <McpAuthorizationsPanel /> : null}
          {activeTab === "memories" && showMemories ? <AgentMemoriesPanel /> : null}
        </div>
      </div>
    </AdminPage>
  );
}

export function AccountPage() {
  const { session, publicSettings } = Route.useRouteContext();
  const { tab: searchTab } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const confirmLeave = useConfirmLeave();

  const selectTab = async (next: AccountTab) => {
    if (!(await confirmLeave())) return;
    void navigate({
      search: next === "profile" ? {} : { tab: next },
      replace: true,
    });
  };

  return (
    <AccountView
      onSelectTab={(next) => void selectTab(next)}
      publicSettings={publicSettings}
      searchTab={searchTab}
      session={session}
    />
  );
}
