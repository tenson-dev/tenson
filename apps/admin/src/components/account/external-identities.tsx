import { Add01Icon, LinkSquare01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { SsoReauthentication, StepUpAuthDialog } from "./step-up-auth-dialog";

export { SsoReauthentication };

export function useIdentityAccount(enabled: boolean) {
  return useQuery({ ...$api.queryOptions("get", "/api/me/identities"), enabled });
}

type IdentityAction = { kind: "bind"; provider: string } | { kind: "unlink"; identityId: string };

export function ExternalIdentitiesPanel() {
  const t = useTranslations("credentials");
  const query = useIdentityAccount(true);
  const action = useApiAction();
  const [selected, setSelected] = useState<IdentityAction | null>(null);
  const account = query.data;

  const availableProviders = account
    ? account.providers.filter(
        ({ id }) =>
          !account.identities.some((identity) => identity.provider === id && identity.enabled),
      )
    : [];

  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
          <HugeiconsIcon aria-hidden="true" className="size-4" icon={LinkSquare01Icon} />
        </div>
        <div className="min-w-0 space-y-1">
          <CardTitle>{t("identities")}</CardTitle>
          <CardDescription>{t("identitiesDescription")}</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isError ? (
          <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
        ) : query.isPending ? (
          <div className="space-y-2.5" aria-busy="true" aria-label={t("loading")}>
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
          </div>
        ) : account ? (
          <>
            {account.identities.length === 0 ? (
              <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                {t("noIdentities")}
              </div>
            ) : (
              <ul className="divide-y rounded-lg border">
                {account.identities.map(({ id, provider, enabled }) => {
                  const providerName =
                    account.providers.find((item) => item.id === provider)?.name ?? provider;
                  const isLastSignInMethod =
                    !account.hasPassword &&
                    !account.identities.some((other) => other.id !== id && other.enabled);

                  return (
                    <li
                      key={id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{providerName}</span>
                          {enabled ? (
                            <DictBadge variant="success">{t("linked")}</DictBadge>
                          ) : (
                            <DictBadge variant="warning">{t("inactiveProvider")}</DictBadge>
                          )}
                        </div>
                        {isLastSignInMethod ? (
                          <p className="text-xs text-muted-foreground">
                            {t("lastSignInMethodHint")}
                          </p>
                        ) : null}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isLastSignInMethod || action.pending}
                        onClick={() => setSelected({ kind: "unlink", identityId: id })}
                      >
                        {t("unlink")}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}

            {availableProviders.length > 0 ? (
              <div className="space-y-2 pt-1">
                <p className="text-xs font-medium text-muted-foreground">
                  {t("availableProviders")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {availableProviders.map(({ id, name }) => (
                    <Button
                      key={id}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={action.pending}
                      onClick={() => setSelected({ kind: "bind", provider: id })}
                    >
                      <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Add01Icon} />
                      {t("bindWith", { name })}
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </CardContent>

      {account ? (
        <StepUpAuthDialog
          open={selected !== null}
          onOpenChange={(open) => !open && setSelected(null)}
          title={selected?.kind === "unlink" ? t("unlink") : t("bind")}
          description={t(selected?.kind === "unlink" ? "unlinkPrompt" : "confirmIdentityChange")}
          confirmLabel={selected?.kind === "unlink" ? t("confirmUnlink") : t("continue")}
          cancelLabel={t("cancel")}
          destructive={selected?.kind === "unlink"}
          pending={action.pending}
          account={account}
          fromSetup={false}
          onConfirm={async (body) => {
            if (!selected) return;
            if (selected.kind === "bind") {
              await action.run(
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
              return;
            }
            await action.run(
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
          }}
        />
      ) : null}
    </Card>
  );
}
