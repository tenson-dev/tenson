import { Link } from "@tanstack/react-router";
import { Badge } from "@workspace/ui/components/badge";
import { useTranslations } from "use-intl";

import type { SystemConfigItem } from "./config-form-dialog";

export function ConfigKeyCell({
  config,
  canReadSettings,
}: {
  config: Pick<SystemConfigItem, "configKey" | "managedGroup">;
  canReadSettings: boolean;
}) {
  const t = useTranslations("system.configs");

  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
        {config.configKey}
      </code>
      {config.managedGroup ? (
        <>
          <Badge variant="secondary">{t("managed")}</Badge>
          {canReadSettings ? (
            <Link
              className="text-xs text-primary underline underline-offset-4"
              search={{ group: config.managedGroup }}
              to="/system/settings"
            >
              {t("openSettings")}
            </Link>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function ConfigValueCell({
  config,
}: {
  config: Pick<SystemConfigItem, "configValue" | "isSensitive">;
}) {
  const t = useTranslations("system.configs");

  if (config.isSensitive) return <Badge variant="outline">{t("sensitiveValue")}</Badge>;
  return (
    <code
      className="block max-w-xs truncate text-xs text-muted-foreground"
      title={config.configValue}
    >
      {config.configValue || t("empty")}
    </code>
  );
}
