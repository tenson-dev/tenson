import { useTranslations } from "use-intl";

import { apiFetchClient } from "../../lib/api";
import { uploadWorkbook } from "../../lib/import-controller";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { ImportDialog } from "../import-dialog";

const path = "/api/users/import";

export function UserImportDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("system.imports");
  return (
    <ImportDialog
      {...props}
      templateUrl={`${path}/template`}
      requestImport={(file) => uploadWorkbook({ path, file, conflictPolicy: "error" })}
      requestJobStatus={(jobId) =>
        apiFetchClient.GET("/api/users/import/jobs/{jobId}", {
          params: { path: { jobId } },
        })
      }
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
