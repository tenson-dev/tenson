import { createFileRoute } from "@tanstack/react-router";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { ApiKeysPanel } from "../../components/account/api-keys-panel";
import { ChangePasswordPanel } from "../../components/account/change-password";
import { ExternalIdentitiesPanel } from "../../components/account/external-identities";
import { LoginDevicesPanel } from "../../components/account/login-devices";
import { MfaSecurityPanel } from "../../components/account/mfa-security-panel";
import { PreferencesPanel } from "../../components/account/preferences";
import { ProfilePanel } from "../../components/account/profile";
import { AdminPage } from "../../components/server-data-table";
import { useConfirmLeave } from "../../components/unsaved-changes";
import { getAdminDocumentTitle } from "../../i18n/document-title";

export const Route = createFileRoute("/_dashboard/account")({
  validateSearch: (search: Record<string, unknown>): { tab?: "credentials" | "mfa" } =>
    search.tab === "credentials" || search.tab === "mfa" ? { tab: search.tab } : {},
  staticData: { breadcrumb: "shell.account" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "account.title") }],
  }),
  component: AccountPage,
});

function AccountPage() {
  const t = useTranslations("account");
  const credentials = useTranslations("credentials");
  const preferences = useTranslations("preferences");
  const { session, publicSettings } = Route.useRouteContext();
  const { tab: searchTab } = Route.useSearch();
  const readOnly = session.impersonatedBy !== null;
  const [tab, setTab] = useState<string>(() => (!readOnly && searchTab ? searchTab : "profile"));
  const confirmLeave = useConfirmLeave();

  return (
    <AdminPage title={t("title")}>
      {readOnly && (
        <Alert>
          <AlertDescription>
            <p>{preferences("impersonationNotice")}</p>
            <p>{preferences("localOnlyNotice")}</p>
          </AlertDescription>
        </Alert>
      )}
      <Tabs
        className="gap-5"
        value={tab}
        onValueChange={(next) => {
          if (typeof next === "string" && next !== tab && confirmLeave()) setTab(next);
        }}
      >
        <TabsList aria-label={t("settings")} className="border-b" variant="line">
          <TabsTrigger value="profile">{t("profile")}</TabsTrigger>
          <TabsTrigger value="password">{t("password")}</TabsTrigger>
          <TabsTrigger value="mfa">{t("mfa")}</TabsTrigger>
          <TabsTrigger value="devices">{t("devices")}</TabsTrigger>
          {!readOnly && <TabsTrigger value="credentials">{credentials("title")}</TabsTrigger>}
          <TabsTrigger value="preferences">{preferences("title")}</TabsTrigger>
        </TabsList>
        <TabsContent value="profile">
          <ProfilePanel profile={session} readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="password">
          <ChangePasswordPanel
            readOnly={readOnly}
            passwordMinLength={publicSettings.passwordMinLength}
          />
        </TabsContent>
        <TabsContent value="mfa">
          <MfaSecurityPanel readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="devices">
          <LoginDevicesPanel readOnly={readOnly} />
        </TabsContent>
        {!readOnly && (
          <TabsContent value="credentials" className="space-y-4">
            <ExternalIdentitiesPanel />
            <ApiKeysPanel />
          </TabsContent>
        )}
        <TabsContent value="preferences">
          <PreferencesPanel />
        </TabsContent>
      </Tabs>
    </AdminPage>
  );
}
