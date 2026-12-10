import { createFileRoute } from "@tanstack/react-router";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs";
import { useTranslations } from "use-intl";

import { ChangePasswordPanel } from "../../components/account/change-password";
import { LoginDevicesPanel } from "../../components/account/login-devices";
import { PreferencesPanel } from "../../components/account/preferences";
import { ProfilePanel } from "../../components/account/profile";
import { AdminPage } from "../../components/server-data-table";

export const Route = createFileRoute("/_dashboard/account")({
  component: AccountPage,
});

function AccountPage() {
  const t = useTranslations("preferences");
  const { session } = Route.useRouteContext();
  const readOnly = session.impersonatedBy !== null;

  return (
    <AdminPage title="个人中心">
      {readOnly && (
        <Alert>
          <AlertDescription>
            <p>{t("impersonationNotice")}</p>
            <p>{t("localOnlyNotice")}</p>
          </AlertDescription>
        </Alert>
      )}
      <Tabs className="gap-5" defaultValue="profile">
        <TabsList aria-label="个人中心设置" className="border-b" variant="line">
          <TabsTrigger value="profile">基本资料</TabsTrigger>
          <TabsTrigger value="password">修改密码</TabsTrigger>
          <TabsTrigger value="devices">登录设备</TabsTrigger>
          <TabsTrigger value="preferences">{t("title")}</TabsTrigger>
        </TabsList>
        <TabsContent value="profile">
          <ProfilePanel profile={session} readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="password">
          <ChangePasswordPanel readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="devices">
          <LoginDevicesPanel readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="preferences">
          <PreferencesPanel />
        </TabsContent>
      </Tabs>
    </AdminPage>
  );
}
