import type { ApiComponents } from "@tenson/api-client";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@tenson/ui/components/card";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../lib/i18n/date";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../feedback/query-error-alert";

export function McpAuthorizationsPanel() {
  const t = useTranslations("agent.mcp");
  const format = useAdminDateTime();
  const query = $api.useQuery("get", "/api/me/mcp-authorizations", {}, { gcTime: 0 });
  const authorize = useApiAction();
  const revoke = useConfirmAction<ApiComponents["schemas"]["McpAuthorization"]>();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("accountTitle")}</CardTitle>
        <CardDescription>{t("accountHelp")}</CardDescription>
      </CardHeader>
      <CardContent>
        {query.isError ? (
          <QueryErrorAlert message={t("oauthFailed")} onRetry={() => void query.refetch()} />
        ) : query.isPending ? (
          <output className="block text-sm text-muted-foreground">{t("loadingAuth")}</output>
        ) : !query.data.length ? (
          <output className="block text-sm text-muted-foreground">{t("emptyAccount")}</output>
        ) : (
          <ul className="divide-y">
            {query.data.map((item) => (
              <li key={item.slug} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {item.name}
                    <Badge variant={item.status === "authorized" ? "secondary" : "outline"}>
                      {t(item.status)}
                    </Badge>
                  </div>
                  {item.expiresAt && (
                    <p className="text-xs text-muted-foreground">
                      {t("expiresAt", { date: format(item.expiresAt) })}
                    </p>
                  )}
                </div>
                {item.status !== "authorized" && (
                  <Button
                    size="sm"
                    disabled={authorize.pending}
                    onClick={() =>
                      void authorize.run(
                        (api) =>
                          api.POST("/api/agents/mcp-servers/{slug}/oauth/authorize", {
                            params: { path: { slug: item.slug } },
                          }),
                        {
                          fallbackError: t("oauthFailed"),
                          onSuccess: (data) => {
                            if (data) window.location.assign(data.authorizationUrl);
                          },
                        },
                      )
                    }
                  >
                    {t("authorize")}
                  </Button>
                )}
                {item.status !== "unauthorized" && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={t("revokeName", { name: item.name })}
                    onClick={() => revoke.request(item)}
                  >
                    {t("revoke")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <ConfirmActionDialog
          controller={revoke}
          title={(item) => t("revokeName", { name: item.name })}
          description={t("accountHelp")}
          confirmText={t("revokeConfirm")}
          onConfirm={({ slug }, run) =>
            run(
              (api) =>
                api.DELETE("/api/me/mcp-authorizations/{slug}", { params: { path: { slug } } }),
              {
                fallbackError: t("oauthFailed"),
                invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
              },
            )
          }
        />
      </CardContent>
    </Card>
  );
}
