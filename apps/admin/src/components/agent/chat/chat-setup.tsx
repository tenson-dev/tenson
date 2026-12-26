import { Link } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { useTranslations } from "use-intl";

import { useHasPermission } from "../../../lib/auth/authz";
import type { AgentCapabilities } from "../shared/capabilities";

export function ChatSetup({ data, failed }: { data?: AgentCapabilities; failed: boolean }) {
  const t = useTranslations("shell.copilot");
  const canAdd = useHasPermission([PERMISSIONS.AGENT_MODEL_LIST, PERMISSIONS.AGENT_MODEL_CREATE]);
  const canAssign = useHasPermission([
    PERMISSIONS.AGENT_SETTING_READ,
    PERMISSIONS.AGENT_SETTING_UPDATE,
  ]);
  if (data?.chatReady || (!data && !failed)) return null;
  const add = data?.models.length === 0;
  const paused = data && !data.chatEnabled;
  const action = add && !paused ? "/agent/models" : "/agent/settings";
  return (
    <output className="block rounded-lg bg-muted px-4 py-3 text-sm">
      {!data ? (
        t("setupError")
      ) : (
        <>
          {paused ? t("paused") : add ? t("noModel") : t("noScene")}{" "}
          {(add && !paused ? canAdd : canAssign) ? (
            <Link
              className="font-medium text-primary underline underline-offset-4"
              to={action}
              search={paused ? { group: "agent" } : {}}
            >
              {paused ? t("settingsLink") : add ? t("addModel") : t("assignScene")}
            </Link>
          ) : (
            t("contactAdmin")
          )}
        </>
      )}
    </output>
  );
}
