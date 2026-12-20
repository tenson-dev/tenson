import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { ALL_PERMISSION_CODES } from "@tenson/shared";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@tenson/ui/components/collapsible";
import { useTranslations } from "use-intl";

import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { useAdminForm, useDialogFormAction } from "../admin-form";
import { PermissionSelector } from "./permission-selector";
import type { Skill } from "./skill-summary";

export type SkillOptions = ApiComponents["schemas"]["AgentSkillOptions"];

export function SkillSettingsSheet({
  item,
  options,
  onClose,
  preview,
}: {
  item: Skill;
  options: SkillOptions;
  onClose: () => void;
  preview?: React.ReactNode;
}) {
  const t = useTranslations("agent.skills");
  const common = useTranslations("system.common");
  const action = useDialogFormAction(onClose);
  const form = useAdminForm({
    defaultValues: {
      agentIds: item.agentIds,
      enabled: item.status === "active",
      requiredPermissions: item.requiredPermissions,
    },
    onSubmit: async ({ value }) => {
      await action.run(
        (api) =>
          api.PATCH("/api/agents/skills/{slug}", {
            params: { path: { slug: item.slug } },
            body: {
              agentIds: value.agentIds,
              status: value.enabled ? "active" : "disabled",
              requiredPermissions: value.requiredPermissions,
            },
          }),
        {
          fallbackError: t("updateFailed"),
          successMessage: t("updated", { name: item.name }),
          invalidateKeys: INVALIDATE_SCOPES.agentSkills,
        },
      );
    },
  });
  return (
    <form.AppForm>
      <form.Sheet
        title={preview ? t("configure") : t("editTitle", { name: item.name })}
        onClose={onClose}
        submitLabel={common("save")}
      >
        {preview}
        <form.AppField name="agentIds">
          {(field) => (
            <field.CheckboxGroup
              label={t("agents")}
              items={options.agents.map((agent) => ({ value: agent.slug, label: agent.name }))}
            />
          )}
        </form.AppField>
        <form.AppField name="enabled">
          {(field) => <field.Switch label={t("enable")} />}
        </form.AppField>
        <form.AppField name="requiredPermissions">
          {(field) => (
            <Collapsible className="space-y-3 border-t pt-4">
              <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 text-sm font-medium">
                {t("requiredPermissions")}
                <span className="ms-auto text-xs text-muted-foreground">
                  {t("selectedPermissions", { count: field.state.value.length })}
                </span>
                <HugeiconsIcon
                  aria-hidden
                  icon={ArrowDown01Icon}
                  className="size-4 transition-transform group-aria-expanded:rotate-180"
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2">
                <p className="text-xs text-muted-foreground">{t("permissionsHelp")}</p>
                <PermissionSelector
                  permissions={options.permissions}
                  value={field.state.value}
                  onChange={(codes) =>
                    field.handleChange(ALL_PERMISSION_CODES.filter((code) => codes.includes(code)))
                  }
                />
              </CollapsibleContent>
            </Collapsible>
          )}
        </form.AppField>
      </form.Sheet>
    </form.AppForm>
  );
}
