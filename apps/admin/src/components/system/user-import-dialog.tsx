import type { ApiPaths } from "@workspace/api-client";
import { useTranslations } from "use-intl";

import { apiFetchClient } from "../../lib/api";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { ImportDialog } from "../import-dialog";

const path = "/api/users/import" satisfies keyof ApiPaths;

export function UserImportDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("system.imports");
  return (
    <ImportDialog
      {...props}
      path={path}
      title={t("title")}
      description={t("description")}
      templateHelp={t("templateHelp")}
      templateFileName={t("fileTemplate")}
      invalidateKeys={INVALIDATE_SCOPES.users}
      requestReport={(fileId) =>
        apiFetchClient.GET("/api/users/import/error-reports/{fileId}/download-url", {
          params: { path: { fileId } },
        })
      }
    />
  );
}
