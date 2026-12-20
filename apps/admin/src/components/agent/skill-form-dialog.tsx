import type { ApiComponents } from "@tenson/api-client";
import { validationMessage } from "@tenson/shared";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm, useDialogFormAction } from "../admin-form";
import { type PermissionCatalogItem, PermissionSelector } from "./permission-selector";

export type AgentSkillItem = ApiComponents["schemas"]["AgentSkill"];

const RESERVED_BUILTIN_SKILL_SLUG = "dept-audit-export";
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const skillFormSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(1, validationMessage("validation.skillSlugRequired"))
    .max(64, validationMessage("validation.skillSlugMax"))
    .refine(
      (value) => value.length === 0 || SLUG_REGEX.test(value),
      validationMessage("validation.skillSlugFormat"),
    )
    .refine(
      (value) => value !== RESERVED_BUILTIN_SKILL_SLUG,
      validationMessage("validation.reservedSkillSlug"),
    ),
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.skillNameRequired"))
    .max(128, validationMessage("validation.skillNameMax")),
  description: z
    .string()
    .trim()
    .min(1, validationMessage("validation.skillDescriptionRequired"))
    .max(1024, validationMessage("validation.skillDescriptionMax")),
  contentMd: z
    .string()
    .trim()
    .min(1, validationMessage("validation.skillContentRequired"))
    .max(32_768, validationMessage("validation.skillContentMax")),
  status: z.enum(["active", "disabled"]),
  requiredPermissions: z.array(z.string()),
});

export interface SkillFormDialogProps {
  open: boolean;
  editingSkill: AgentSkillItem | null;
  permissions?: readonly PermissionCatalogItem[];
  onOpenChange: (open: boolean) => void;
}

export function SkillFormDialog(props: SkillFormDialogProps) {
  if (!props.open) return null;
  return <SkillFormDialogBody {...props} key={props.editingSkill?.slug ?? "create"} />;
}

function SkillFormDialogBody({
  open,
  editingSkill,
  permissions,
  onOpenChange,
}: SkillFormDialogProps) {
  const t = useTranslations("agent.skills");
  const tCommon = useTranslations("system.common");
  const action = useDialogFormAction(() => onOpenChange(false));

  const form = useAdminForm({
    defaultValues: {
      slug: editingSkill?.slug ?? "",
      name: editingSkill?.name ?? "",
      description: editingSkill?.description ?? "",
      contentMd: editingSkill?.contentMd ?? "",
      status: (editingSkill?.status ?? "active") as "active" | "disabled",
      requiredPermissions: [...(editingSkill?.requiredPermissions ?? [])] as string[],
    },
    ...formValidation(skillFormSchema),
    onSubmit: async ({ value }) => {
      const normalizedPermissions = [
        ...new Set(value.requiredPermissions),
      ] as AgentSkillItem["requiredPermissions"];
      const payload = {
        name: value.name.trim(),
        description: value.description.trim(),
        contentMd: value.contentMd.trim(),
        requiredPermissions: normalizedPermissions,
        agentIds: editingSkill?.agentIds ?? ["copilot"],
        status: value.status,
      };

      if (editingSkill) {
        await action.run(
          (api) =>
            api.PUT("/api/agents/skills/{slug}", {
              params: { path: { slug: editingSkill.slug } },
              body: payload,
            }),
          {
            fallbackError: t("updateFailed"),
            successMessage: t("updated", { name: payload.name }),
            invalidateKeys: INVALIDATE_SCOPES.agentSkills,
          },
        );
        return;
      }

      await action.run(
        (api) =>
          api.POST("/api/agents/skills", {
            body: {
              slug: value.slug.trim(),
              ...payload,
            },
          }),
        {
          fallbackError: t("createFailed"),
          successMessage: t("created", { name: payload.name }),
          invalidateKeys: INVALIDATE_SCOPES.agentSkills,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-2xl"
        description={t("formDescription")}
        onOpenChange={onOpenChange}
        open={open}
        submitLabel={editingSkill ? tCommon("save") : t("create")}
        title={editingSkill ? t("editTitle", { name: editingSkill.name }) : t("create")}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="slug">
            {(field) => (
              <field.Text
                description={t("slugHelp")}
                disabled={Boolean(editingSkill)}
                id="agent-skill-slug"
                label={t("slug")}
                maxLength={64}
                placeholder={t("slugPlaceholder")}
                required
              />
            )}
          </form.AppField>

          <form.AppField name="name">
            {(field) => (
              <field.Text
                id="agent-skill-name"
                label={t("name")}
                maxLength={128}
                placeholder={t("namePlaceholder")}
                required
              />
            )}
          </form.AppField>
        </div>

        <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
          <form.AppField name="description">
            {(field) => (
              <field.Text
                id="agent-skill-description"
                label={t("skillDescription")}
                maxLength={1024}
                placeholder={t("descriptionPlaceholder")}
                required
              />
            )}
          </form.AppField>

          <form.AppField name="status">
            {(field) => (
              <field.Segmented
                fullWidth
                id="agent-skill-status"
                items={[
                  { value: "active", label: t("statusActive") },
                  { value: "disabled", label: t("statusDisabled") },
                ]}
                label={tCommon("status")}
              />
            )}
          </form.AppField>
        </div>

        <form.AppField name="contentMd">
          {(field) => (
            <field.Textarea
              className="font-mono text-xs"
              description={t("contentHelp")}
              id="agent-skill-content"
              label={t("contentMd")}
              maxLength={32_768}
              placeholder={t("contentPlaceholder")}
              required
              rows={8}
            />
          )}
        </form.AppField>

        <form.AppField name="requiredPermissions">
          {(field) => (
            <field.Control
              description={t("permissionsHelp")}
              group
              id="agent-skill-permissions"
              label={t("requiredPermissions")}
              labelAction={
                <span className="text-xs text-muted-foreground">
                  {t("selectedPermissions", { count: field.state.value.length })}
                </span>
              }
            >
              {(attrs) => (
                <PermissionSelector
                  ariaDescribedBy={attrs["aria-describedby"]}
                  ariaLabelledBy={attrs["aria-labelledby"]}
                  idPrefix="agent-skill-perm"
                  invalid={attrs["aria-invalid"]}
                  onChange={field.handleChange}
                  permissions={permissions}
                  value={field.state.value}
                />
              )}
            </field.Control>
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
