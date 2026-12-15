import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { QueryErrorAlert } from "../query-error-alert";

type IdentityAccount = ApiComponents["schemas"]["AccountIdentities"];

export function useIdentityAccount(enabled: boolean) {
  return useQuery({ ...$api.queryOptions("get", "/api/me/identities"), enabled });
}

export function SsoReauthentication({
  account,
  fromSetup,
}: {
  account: IdentityAccount;
  fromSetup: boolean;
}) {
  const t = useTranslations("credentials");
  const action = useApiAction();
  const providers = account.providers.filter(({ id }) =>
    account.identities.some((identity) => identity.provider === id && identity.enabled),
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {providers.map(({ id, name }) => (
        <Button
          key={id}
          type="button"
          variant="outline"
          disabled={action.pending}
          onClick={() =>
            void action.run(
              (api) =>
                api.POST("/api/me/identities/{provider}/reauthenticate", {
                  params: { path: { provider: id } },
                  body: { fromSetup },
                }),
              {
                fallbackError: t("changeFailed"),
                onSuccess: (data) => {
                  if (data) window.location.assign(data.authorizationUrl);
                },
              },
            )
          }
        >
          {t("verifyWith", { name })}
        </Button>
      ))}
    </div>
  );
}

type IdentityAction = { kind: "bind"; provider: string } | { kind: "unlink"; identityId: string };

export function ExternalIdentitiesPanel() {
  const t = useTranslations("credentials");
  const query = useIdentityAccount(true);
  const action = useApiAction();
  const [selected, setSelected] = useState<IdentityAction | null>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const account = query.data;
  const request = (target: IdentityAction) => {
    setCurrentPassword("");
    setSelected(target);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("identities")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isError ? (
          <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
        ) : null}
        {query.isPending ? <p className="text-sm text-muted-foreground">{t("loading")}</p> : null}
        {account?.identities.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noIdentities")}</p>
        ) : null}
        <ul className="divide-y">
          {account?.identities.map(({ id, provider, enabled }) => (
            <li key={id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div>
                {account.providers.find((item) => item.id === provider)?.name ?? provider}
                {!enabled ? (
                  <span className="ms-2 text-sm text-muted-foreground">
                    {t("inactiveProvider")}
                  </span>
                ) : null}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  !account.hasPassword &&
                  !account.identities.some((other) => other.id !== id && other.enabled)
                }
                onClick={() => request({ kind: "unlink", identityId: id })}
              >
                {t("unlink")}
              </Button>
            </li>
          ))}
        </ul>
        {account && (
          <div className="flex flex-wrap gap-2">
            {account.providers
              .filter(
                ({ id }) =>
                  !account.identities.some(
                    (identity) => identity.provider === id && identity.enabled,
                  ),
              )
              .map(({ id, name }) => (
                <Button
                  key={id}
                  type="button"
                  variant="outline"
                  onClick={() => request({ kind: "bind", provider: id })}
                >
                  {t("bindWith", { name })}
                </Button>
              ))}
          </div>
        )}
      </CardContent>
      <Dialog open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selected?.kind === "unlink" ? t("unlink") : t("bind")}</DialogTitle>
            <DialogDescription>{t("confirmIdentityChange")}</DialogDescription>
          </DialogHeader>
          {account && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!selected) return;
                const body = account.hasPassword ? { currentPassword } : {};
                if (selected.kind === "bind") {
                  void action.run(
                    (api) =>
                      api.POST("/api/me/identities/{provider}/bind", {
                        params: { path: { provider: selected.provider } },
                        body,
                      }),
                    {
                      fallbackError: t("changeFailed"),
                      onSuccess: (data) => {
                        if (data) window.location.assign(data.authorizationUrl);
                      },
                    },
                  );
                } else {
                  void action.run(
                    (api) =>
                      api.POST("/api/me/identities/{identityId}/unlink", {
                        params: { path: { identityId: selected.identityId } },
                        body,
                      }),
                    {
                      fallbackError: t("changeFailed"),
                      invalidateKeys: INVALIDATE_SCOPES.identities,
                      onSuccess: () => setSelected(null),
                    },
                  );
                }
              }}
            >
              {account.hasPassword ? (
                <div>
                  <FieldLabel required htmlFor="identity-password">
                    {t("password")}
                  </FieldLabel>
                  <Input
                    id="identity-password"
                    autoComplete="current-password"
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                  />
                </div>
              ) : (
                <SsoReauthentication account={account} fromSetup={false} />
              )}
              <Button
                type="submit"
                disabled={action.pending || (!account.hasPassword && !account.recentSso)}
              >
                {t("continue")}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
