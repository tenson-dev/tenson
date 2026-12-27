import { ArrowUp01Icon, ArrowDown01Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { Button } from "@tenson/ui/components/button";
import { useTranslations } from "use-intl";

import { withAdminFieldGroup } from "../../form/admin-form";

type Assignment = NonNullable<ApiComponents["schemas"]["AgentModelScenes"]["chat"]>;

export const ModelFallbackFields = withAdminFieldGroup<
  Pick<Assignment, "modelId" | "fallbackModelIds" | "attemptTimeoutMs">,
  unknown,
  { languages: { value: string; label: string }[]; canUpdate: boolean; disabled: boolean }
>({
  render: function FallbackFields({ group, languages, canUpdate, disabled }) {
    const t = useTranslations("agent.settings.scenes");
    const modelId = useSelector(group.store, (state) => state.values.modelId);
    const fallbackIds = useSelector(group.store, (state) => state.values.fallbackModelIds) ?? [];
    const available = languages.filter(
      (item) => item.value !== modelId && !fallbackIds.includes(item.value),
    );
    return (
      <>
        <group.AppField name="fallbackModelIds">
          {(field) => (
            <>
              <field.Select
                label={t("fallbacks")}
                items={available}
                disabled={disabled || !modelId || !available.length}
                placeholder={t("addFallback")}
                value={null}
                onValueChange={(id) => field.handleChange([...fallbackIds, id])}
              />
              {fallbackIds.length > 0 ? (
                <ol className="space-y-1.5">
                  {fallbackIds.map((id, index) => {
                    const label = languages.find((item) => item.value === id)!.label;
                    function move(to: number) {
                      const ids = fallbackIds.toSpliced(index, 1);
                      ids.splice(to, 0, id);
                      field.handleChange(ids);
                    }
                    return (
                      <li
                        key={id}
                        className="flex items-center gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-sm shadow-2xs"
                      >
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground tabular-nums">
                          {index + 1}
                        </span>
                        <span className="min-w-0 flex-1 truncate" title={label}>
                          {label}
                        </span>
                        {canUpdate ? (
                          <div className="flex shrink-0 items-center gap-0.5">
                            {[
                              {
                                name: t("moveUp", { model: label }),
                                icon: ArrowUp01Icon,
                                blocked: index === 0,
                                action: () => move(index - 1),
                              },
                              {
                                name: t("moveDown", { model: label }),
                                icon: ArrowDown01Icon,
                                blocked: index === fallbackIds.length - 1,
                                action: () => move(index + 1),
                              },
                              {
                                name: t("removeFallback", { model: label }),
                                icon: Cancel01Icon,
                                blocked: false,
                                action: () => field.handleChange(fallbackIds.toSpliced(index, 1)),
                              },
                            ].map(({ name, icon, blocked, action }) => (
                              <Button
                                key={name}
                                aria-label={name}
                                title={name}
                                disabled={disabled || blocked}
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                onClick={action}
                              >
                                <HugeiconsIcon aria-hidden icon={icon} />
                              </Button>
                            ))}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              ) : null}
            </>
          )}
        </group.AppField>
        <group.AppField name="attemptTimeoutMs">
          {(field) => (
            <field.Number
              label={t("timeout")}
              placeholder={t("noTimeout")}
              min={1}
              max={2147483647}
              step={1}
              disabled={disabled}
            />
          )}
        </group.AppField>
      </>
    );
  },
});
