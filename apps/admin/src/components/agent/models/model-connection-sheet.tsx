import { Link01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Badge } from "@tenson/ui/components/badge";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { formValidation, useAdminForm, useDialogFormAction } from "../../form/admin-form";
import { type AgentModel, type ModelConnection, useProviderName } from "./model-catalog";
import { connectionBody, connectionSchema, ModelConnectionFields } from "./model-connection-fields";

interface ModelConnectionSheetProps {
  connection: ModelConnection;
  models: AgentModel[];
  onClose: () => void;
}

export function ModelConnectionSheet({ connection, models, onClose }: ModelConnectionSheetProps) {
  const t = useTranslations("agent.models");
  const common = useTranslations("system.common");
  const providerName = useProviderName();
  const save = useDialogFormAction(onClose);
  const schema = z.object({ connection: connectionSchema(connection) });
  const { id, provider, name, baseUrl, accountId, gatewayId } = connection;
  const form = useAdminForm({
    defaultValues: { connection: { provider, name, baseUrl, accountId, gatewayId, apiKey: "" } },
    ...formValidation(schema),
    onSubmit: async ({ value }) => {
      const body = connectionBody(schema.parse(value).connection);
      await save.run(
        (api) => api.PUT("/api/agents/models/connections/{id}", { params: { path: { id } }, body }),
        {
          fallbackError: t("connectionFailed"),
          successMessage: t("connectionSaved"),
          invalidateKeys: INVALIDATE_SCOPES.agentModels,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Sheet
        title={
          <span className="flex items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
              <HugeiconsIcon aria-hidden icon={Link01Icon} className="size-4" />
            </span>
            {t("editConnection")}
          </span>
        }
        onClose={onClose}
        submitLabel={common("save")}
      >
        <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
          <p className="text-sm font-medium">{t("impact", { count: models.length })}</p>
          <ScrollArea className="max-h-24">
            <ul className="flex flex-wrap gap-1.5">
              {models.map((model) => (
                <li key={model.id}>
                  <Badge variant="outline" className="max-w-full bg-background">
                    <span className="truncate" title={model.name}>
                      {model.displayName || model.name}
                    </span>
                  </Badge>
                </li>
              ))}
            </ul>
          </ScrollArea>
        </div>
        <section className="space-y-4 rounded-xl border bg-muted/20 p-4">
          <h3 className="text-sm font-semibold">{t("accessSettings")}</h3>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <form.AppField name="connection.provider">
              {(field) => (
                <field.Select
                  disabled
                  label={t("provider")}
                  items={[{ value: provider, label: providerName(provider) }]}
                />
              )}
            </form.AppField>
            <ModelConnectionFields form={form} fields="connection" saved={connection} />
          </div>
        </section>
      </form.Sheet>
    </form.AppForm>
  );
}
