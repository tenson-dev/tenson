import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

import langfuseLogo from "@/assets/observability/langfuse.svg?no-inline";
import phoenixLogo from "@/assets/observability/phoenix.svg?no-inline";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { useAdminForm } from "../../form/admin-form";
import { SettingsPanelSkeleton } from "../../system/settings-panel-skeleton";

const path = "/api/agents/settings/observability";
type Settings = ApiComponents["schemas"]["ObservabilitySettings"];

export function ObservabilitySettingsForm({ canUpdate }: { canUpdate: boolean }) {
  const query = $api.useQuery("get", path);
  const t = useTranslations("agent.settings");
  if (query.isError)
    return <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />;
  if (!query.data) return <SettingsPanelSkeleton label={t("loading")} rows={4} />;
  return <ObservabilityEditor settings={query.data} canUpdate={canUpdate} />;
}

function toFormValues(settings: Settings) {
  return {
    phoenixEnabled: settings.phoenixEnabled,
    phoenixEndpoint: settings.phoenixEndpoint,
    phoenixApiKey: "",
    clearPhoenixApiKey: false,
    langfuseEnabled: settings.langfuseEnabled,
    langfuseBaseUrl: settings.langfuseBaseUrl,
    langfusePublicKey: settings.langfusePublicKey,
    langfuseSecretKey: "",
    clearLangfuseSecretKey: false,
  };
}

function ObservabilityEditor({ settings, canUpdate }: { settings: Settings; canUpdate: boolean }) {
  const t = useTranslations("agent.observability");
  const common = useTranslations("system.common");
  const settingsLabels = useTranslations("system.settings");
  const action = useApiAction();
  const form = useAdminForm({
    defaultValues: toFormValues(settings),
    onSubmit: async ({ value, formApi }) => {
      await action.run(
        (api) =>
          api.PUT(path, {
            body: {
              phoenixEnabled: value.phoenixEnabled,
              phoenixEndpoint: value.phoenixEndpoint.trim(),
              phoenixApiKey: value.clearPhoenixApiKey
                ? null
                : value.phoenixApiKey.trim() || undefined,
              langfuseEnabled: value.langfuseEnabled,
              langfuseBaseUrl: value.langfuseBaseUrl.trim(),
              langfusePublicKey: value.langfusePublicKey.trim(),
              langfuseSecretKey: value.clearLangfuseSecretKey
                ? null
                : value.langfuseSecretKey.trim() || undefined,
            },
          }),
        {
          fallbackError: t("saveFailed"),
          successMessage: t("saved"),
          invalidateKeys: INVALIDATE_SCOPES.agentObservability,
          onSuccess: (data) => {
            if (data) formApi.reset(toFormValues(data));
          },
        },
      );
    },
  });

  const values = useSelector(form.store, (s) => s.values);
  const dirty = useSelector(form.store, (s) => s.isDirty);

  const phoenixMustReplace =
    settings.hasPhoenixApiKey &&
    settings.phoenixEndpoint !== values.phoenixEndpoint.trim() &&
    !values.clearPhoenixApiKey &&
    !values.phoenixApiKey.trim();

  const langfuseMustReplace =
    settings.hasLangfuseSecretKey &&
    settings.langfuseBaseUrl !== values.langfuseBaseUrl.trim() &&
    !values.clearLangfuseSecretKey &&
    !values.langfuseSecretKey.trim();

  const langfuseHasEffectiveSecret =
    Boolean(values.langfuseSecretKey.trim()) ||
    (settings.hasLangfuseSecretKey && !values.clearLangfuseSecretKey);

  const blocked =
    !canUpdate ||
    action.pending ||
    phoenixMustReplace ||
    langfuseMustReplace ||
    (values.phoenixEnabled && !values.phoenixEndpoint.trim()) ||
    (values.langfuseEnabled &&
      (!values.langfuseBaseUrl.trim() ||
        !values.langfusePublicKey.trim() ||
        !langfuseHasEffectiveSecret));

  const fallbackCollectors = [
    settings.envFallback.phoenix ? t("phoenixTitle") : null,
    settings.envFallback.langfuse ? t("langfuseTitle") : null,
  ].filter(Boolean);

  return (
    <form.AppForm>
      <form.Form className="max-w-3xl space-y-4" blocked={blocked} protectUnsaved={canUpdate}>
        {fallbackCollectors.length > 0 ? (
          <Alert>
            <AlertDescription>
              {t("envFallbackNotice", { collectors: fallbackCollectors.join(" / ") })}
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="overflow-hidden rounded-xl border bg-card shadow-2xs">
          <div className="space-y-1 border-b px-5 py-4 sm:px-6">
            <h2 className="text-base font-semibold tracking-tight text-foreground">{t("title")}</h2>
            <p className="text-sm text-muted-foreground">{t("description")}</p>
          </div>
          <fieldset disabled={!canUpdate || action.pending} className="divide-y divide-border/70">
            <div className="space-y-4 px-5 py-5 sm:px-6">
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/30"
                >
                  <img alt="" className="size-5 object-contain" src={phoenixLogo} />
                </span>
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-medium text-foreground">{t("phoenixTitle")}</h3>
                  <p className="text-xs text-muted-foreground">{t("phoenixDescription")}</p>
                </div>
              </div>
              <form.AppField name="phoenixEnabled">
                {(field) => <field.Switch label={t("phoenixEnabled")} />}
              </form.AppField>
              <div
                className={cn(
                  "space-y-4 transition-opacity",
                  !values.phoenixEnabled && "opacity-60",
                )}
              >
                <form.AppField name="phoenixEndpoint">
                  {(field) => (
                    <field.Text
                      label={t("phoenixEndpoint")}
                      type="url"
                      placeholder="https://phoenix.example.com"
                      required={values.phoenixEnabled}
                      maxLength={2048}
                    />
                  )}
                </form.AppField>
                {canUpdate ? (
                  <>
                    <form.AppField name="phoenixApiKey">
                      {(field) => (
                        <field.Password
                          label={t("phoenixApiKey")}
                          disabled={values.clearPhoenixApiKey}
                          required={phoenixMustReplace}
                          description={
                            phoenixMustReplace
                              ? t("changeKey")
                              : settings.hasPhoenixApiKey
                                ? t("keepKey")
                                : undefined
                          }
                          maxLength={4096}
                        />
                      )}
                    </form.AppField>
                    {settings.hasPhoenixApiKey ? (
                      <div className="rounded-lg border bg-muted/25 px-3.5 py-2.5">
                        <form.AppField name="clearPhoenixApiKey">
                          {(field) => <field.Switch label={t("clearKey")} />}
                        </form.AppField>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>

            <div className="space-y-4 px-5 py-5 sm:px-6">
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/30"
                >
                  <img alt="" className="size-5 object-contain" src={langfuseLogo} />
                </span>
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-medium text-foreground">{t("langfuseTitle")}</h3>
                  <p className="text-xs text-muted-foreground">{t("langfuseDescription")}</p>
                </div>
              </div>
              <form.AppField name="langfuseEnabled">
                {(field) => <field.Switch label={t("langfuseEnabled")} />}
              </form.AppField>
              <div
                className={cn(
                  "space-y-4 transition-opacity",
                  !values.langfuseEnabled && "opacity-60",
                )}
              >
                <form.AppField name="langfuseBaseUrl">
                  {(field) => (
                    <field.Text
                      label={t("langfuseBaseUrl")}
                      type="url"
                      placeholder="https://cloud.langfuse.com"
                      required={values.langfuseEnabled}
                      maxLength={2048}
                    />
                  )}
                </form.AppField>
                <form.AppField name="langfusePublicKey">
                  {(field) => (
                    <field.Text
                      label={t("langfusePublicKey")}
                      placeholder="pk-lf-..."
                      required={values.langfuseEnabled}
                      maxLength={512}
                    />
                  )}
                </form.AppField>
                {canUpdate ? (
                  <>
                    <form.AppField name="langfuseSecretKey">
                      {(field) => (
                        <field.Password
                          label={t("langfuseSecretKey")}
                          disabled={values.clearLangfuseSecretKey}
                          required={
                            langfuseMustReplace ||
                            (values.langfuseEnabled && !langfuseHasEffectiveSecret)
                          }
                          description={
                            langfuseMustReplace
                              ? t("changeKey")
                              : settings.hasLangfuseSecretKey
                                ? t("keepKey")
                                : undefined
                          }
                          maxLength={4096}
                        />
                      )}
                    </form.AppField>
                    {settings.hasLangfuseSecretKey ? (
                      <div className="rounded-lg border bg-muted/25 px-3.5 py-2.5">
                        <form.AppField name="clearLangfuseSecretKey">
                          {(field) => <field.Switch label={t("clearKey")} />}
                        </form.AppField>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
          </fieldset>
          {canUpdate ? (
            <div className="flex flex-wrap items-center justify-end gap-3 border-t bg-muted/25 px-5 py-3.5 sm:px-6">
              {dirty ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
                  {settingsLabels("unsavedChanges")}
                </span>
              ) : null}
              <Button type="submit" disabled={blocked}>
                {common("save")}
              </Button>
            </div>
          ) : null}
        </div>
      </form.Form>
    </form.AppForm>
  );
}
