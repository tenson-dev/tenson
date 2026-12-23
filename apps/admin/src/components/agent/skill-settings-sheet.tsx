import { ArrowDown01Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { ALL_PERMISSION_CODES } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@tenson/ui/components/collapsible";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { useAdminForm, useDialogFormAction } from "../admin-form";
import { PermissionSelector } from "./permission-selector";
import type { Skill } from "./skill-summary";

export type SkillOptions = ApiComponents["schemas"]["AgentSkillOptions"];

export function useSkillSync(onSuccess?: (item: Skill | undefined) => void) {
  const t = useTranslations("agent.skills");
  const action = useApiAction();
  return {
    pending: action.pending,
    run(item: Skill) {
      void action.run(
        (api) =>
          api.POST("/api/agents/skills/{slug}/sync", { params: { path: { slug: item.slug } } }),
        {
          fallbackError: t("syncFailed"),
          successMessage: t("synced", { name: item.name }),
          invalidateKeys: INVALIDATE_SCOPES.agentSkills,
          onSuccess,
        },
      );
    },
  };
}

export function SkillImportTitle({ step }: { step: 1 | 2 }) {
  const t = useTranslations("agent.skills");
  return (
    <span className="flex flex-col gap-4">
      {t("create")}
      <span className="-me-10 flex items-center gap-3 text-sm font-medium">
        {(["stepOne", "configure"] as const).map((key, index) => {
          const current = step === index + 1;
          return (
            <span
              key={key}
              className="flex items-center gap-2 whitespace-nowrap last:flex-1 last:before:me-1 last:before:h-px last:before:min-w-6 last:before:flex-1 last:before:bg-border"
            >
              <span
                aria-hidden
                className={
                  current
                    ? "grid size-6 shrink-0 place-items-center rounded-full bg-primary text-xs text-primary-foreground"
                    : "grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs text-muted-foreground"
                }
              >
                {index + 1}
              </span>
              <span
                aria-current={current ? "step" : undefined}
                className={current ? "text-foreground" : "text-muted-foreground"}
              >
                {t(key)}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}

export function SkillSettingsSheet({
  item,
  options,
  onClose,
  preview,
  onSynced,
}: {
  item: Skill;
  options: SkillOptions;
  onClose: () => void;
  preview?: React.ReactNode;
  onSynced?: (item: Skill | undefined) => void;
}) {
  const t = useTranslations("agent.skills");
  const common = useTranslations("system.common");
  const sync = useSkillSync(onSynced);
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
        title={preview ? <SkillImportTitle step={2} /> : t("editTitle", { name: item.name })}
        onClose={onClose}
        submitLabel={common("save")}
      >
        {preview}
        {!preview && item.sourceRef && !item.isBuiltin && (
          <section className="space-y-2 rounded-xl border bg-muted/20 p-4">
            <h3 className="text-sm font-medium">{t("sourceRef")}</h3>
            <p className="text-xs break-all text-muted-foreground">{item.sourceRef}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => sync.run(item)}
              disabled={sync.pending}
            >
              <HugeiconsIcon
                aria-hidden
                icon={RefreshIcon}
                className={sync.pending ? "animate-spin" : undefined}
              />
              {t(sync.pending ? "syncing" : "sync")}
            </Button>
          </section>
        )}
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
              <CollapsibleContent>
                <field.Control
                  group
                  label={t("requiredPermissions")}
                  description={t("permissionsHelp")}
                >
                  {(attrs) => (
                    <PermissionSelector
                      ariaLabelledBy={attrs["aria-labelledby"]}
                      permissions={options.permissions}
                      value={field.state.value}
                      onChange={(codes) =>
                        field.handleChange(
                          ALL_PERMISSION_CODES.filter((code) => codes.includes(code)),
                        )
                      }
                    />
                  )}
                </field.Control>
              </CollapsibleContent>
            </Collapsible>
          )}
        </form.AppField>
      </form.Sheet>
    </form.AppForm>
  );
}
