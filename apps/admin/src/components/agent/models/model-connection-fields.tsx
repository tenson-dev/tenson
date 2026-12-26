import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { validationMessage } from "@tenson/shared";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { withAdminFieldGroup } from "../../form/admin-form";
import type { ModelCatalog, ModelConnection } from "./model-catalog";

export function newConnection(provider: Pick<ModelCatalog["providers"][number], "id" | "baseUrl">) {
  return {
    name: provider.id === "ollama" ? "Ollama" : "",
    provider: provider.id,
    baseUrl: provider.baseUrl,
    apiKey: "",
    accountId: "",
    gatewayId: "",
  };
}

function canOmitKey(provider: string) {
  return provider === "custom" || provider === "ollama";
}

function requiresKey(draft: ReturnType<typeof newConnection>, saved?: ModelConnection) {
  if (!saved?.hasApiKey) return !canOmitKey(draft.provider);
  return (
    draft.baseUrl.trim() !== saved.baseUrl ||
    draft.accountId.trim() !== saved.accountId ||
    draft.gatewayId.trim() !== saved.gatewayId
  );
}

const fieldsSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.agentModelConnectionRequired"))
      .max(128),
    provider: z.string(),
    baseUrl: z
      .string()
      .trim()
      .max(2048)
      .refine((value) => {
        const parsed = URL.parse(value);
        return (
          parsed !== null &&
          (parsed.protocol === "https:" || parsed.protocol === "http:") &&
          !parsed.username &&
          !parsed.password &&
          !value.includes("?") &&
          !value.includes("#")
        );
      }, validationMessage("validation.agentModelUrlInvalid")),
    apiKey: z.string().trim().max(4096),
    accountId: z.string().trim().max(128),
    gatewayId: z.string().trim().max(128),
  })
  .refine((draft) => draft.provider !== "cloudflare" || /^[0-9a-f]{32}$/i.test(draft.accountId), {
    path: ["accountId"],
    error: validationMessage("validation.agentModelAccountInvalid"),
  })
  .refine((draft) => draft.provider !== "cloudflare" || /^[A-Za-z0-9-]+$/.test(draft.gatewayId), {
    path: ["gatewayId"],
    error: validationMessage("validation.agentModelGatewayInvalid"),
  });

export function connectionSchema(saved?: ModelConnection) {
  return fieldsSchema.refine((draft) => !requiresKey(draft, saved) || draft.apiKey.length > 0, {
    path: ["apiKey"],
    error: validationMessage("validation.agentModelApiKeyRequired"),
  });
}

export function connectionBody({
  apiKey,
  ...fields
}: z.output<typeof fieldsSchema>): ApiComponents["schemas"]["AgentModelConnectionBody"] {
  return apiKey ? { ...fields, apiKey } : fields;
}

export const ModelConnectionFields = withAdminFieldGroup<
  z.input<typeof fieldsSchema>,
  unknown,
  { saved?: ModelConnection }
>({
  defaultValues: newConnection({ id: "", baseUrl: "" }),
  render: function ConnectionFields({ group, saved }) {
    const t = useTranslations("agent.models");
    const provider = useSelector(group.store, (state) => state.values.provider);
    const required = useSelector(group.store, (state) => requiresKey(state.values, saved));
    const optional = canOmitKey(provider);
    const editable = optional || provider === "neon";
    // 即使密钥尚未保存，也只能发往填写密钥时指定的地址和网关。
    const clearKey = { onChange: () => group.setFieldValue("apiKey", "") };
    return (
      <>
        <group.AppField name="name">
          {(field) => (
            <field.Text
              label={t("connectionName")}
              maxLength={128}
              required
              placeholder={t("connectionPlaceholder")}
            />
          )}
        </group.AppField>
        <group.AppField name="baseUrl" listeners={clearKey}>
          {(field) => (
            <field.Text
              label={t("baseUrl")}
              type="url"
              fieldClassName="sm:col-span-2"
              className="font-mono text-xs disabled:bg-muted/60 disabled:text-foreground/75 disabled:opacity-100"
              maxLength={2048}
              autoComplete="off"
              required={editable}
              disabled={!editable}
              descriptionClassName="text-xs"
              description={
                optional ? t("privateAddress") : provider === "neon" ? t("neonHelp") : undefined
              }
              placeholder={
                provider === "neon"
                  ? "https://br-example-api.ai.c-2.us-east-2.aws.neon.tech"
                  : "https://api.example.com/v1"
              }
            />
          )}
        </group.AppField>
        {provider === "cloudflare" ? (
          <>
            <group.AppField name="accountId" listeners={clearKey}>
              {(field) => (
                <field.Text
                  label={t("accountId")}
                  placeholder={t("accountIdPlaceholder")}
                  required
                  maxLength={128}
                />
              )}
            </group.AppField>
            <group.AppField name="gatewayId" listeners={clearKey}>
              {(field) => (
                <field.Text
                  label={t("gatewayId")}
                  placeholder={t("gatewayIdPlaceholder")}
                  required
                  maxLength={128}
                />
              )}
            </group.AppField>
          </>
        ) : null}
        {provider !== "ollama" ? (
          <group.AppField name="apiKey">
            {(field) => (
              <field.Password
                label={t("apiKey")}
                fieldClassName="sm:col-span-2"
                maxLength={4096}
                required={required}
                descriptionClassName="text-xs"
                description={
                  saved?.hasApiKey
                    ? t(required ? "replaceKey" : "keepKey")
                    : optional
                      ? t("optionalApiKey")
                      : undefined
                }
              />
            )}
          </group.AppField>
        ) : null}
      </>
    );
  },
});
