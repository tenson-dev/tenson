import { PaperclipIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import {
  ATTACHMENT_EXAMPLE_FIELDS,
  attachmentExampleRecordNoSchema,
  PERMISSIONS,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { FieldLegend, FieldSet } from "@workspace/ui/components/field";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api, apiFetchClient } from "../lib/api";
import { useApiAction } from "../lib/api-action";
import { formatApiErrorMessage } from "../lib/api-error";
import { useHasPermission } from "../lib/authz";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../lib/query-keys";
import { formValidation, useAdminForm } from "./admin-form";
import { AttachmentField, useAttachmentField } from "./attachment-field";
import { AttachmentList } from "./attachment-list";
import { Can } from "./can";
import { QueryErrorAlert } from "./query-error-alert";
import { AdminPage } from "./server-data-table";

interface AttachmentExampleProps {
  recordNo?: string;
  onOpen: (recordNo: string) => void;
}

const recordSchema = z.object({ recordNo: attachmentExampleRecordNoSchema });

export function AttachmentExample({ recordNo, onOpen }: AttachmentExampleProps) {
  const t = useTranslations("showcase.attachmentExample");
  const canRead = useHasPermission(PERMISSIONS.EXAMPLE_ATTACHMENT_READ);
  const [creating, setCreating] = useState(false);
  return (
    <AdminPage
      title={t("title")}
      description={t("description")}
      className="max-w-3xl"
      actions={
        <Can permission={PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE}>
          <Button onClick={() => setCreating(true)}>{t("create")}</Button>
          {creating && (
            <CreateRecordDialog
              onOpenChange={setCreating}
              onSaved={(next) => {
                setCreating(false);
                if (canRead) onOpen(next);
              }}
            />
          )}
        </Can>
      }
    >
      <Can permission={PERMISSIONS.EXAMPLE_ATTACHMENT_READ}>
        <RecordLookup recordNo={recordNo} onOpen={onOpen} />
        {recordNo && <RecordDetail recordNo={recordNo} />}
      </Can>
    </AdminPage>
  );
}

function CreateRecordDialog({
  onOpenChange,
  onSaved,
}: {
  onOpenChange: (open: boolean) => void;
  onSaved: (recordNo: string) => void;
}) {
  const t = useTranslations("showcase.attachmentExample");
  const common = useTranslations();
  const supplements = useAttachmentField(ATTACHMENT_EXAMPLE_FIELDS.supplements);
  const action = useApiAction();
  const form = useAdminForm({
    defaultValues: { recordNo: "" },
    ...formValidation(recordSchema),
    onSubmit: async ({ value }) => {
      const ids = await supplements.prepare();
      if (ids === null) return;
      const recordNo = value.recordNo.trim();
      await action.run(
        (api) =>
          api.POST("/api/attachment-examples", {
            body: { recordNo, supplements: ids },
          }),
        {
          fallbackError: t("saveFailed"),
          successMessage: t("saved"),
          invalidateKeys: INVALIDATE_SCOPES.attachmentExamples,
          onSuccess: () => onSaved(recordNo),
        },
      );
    },
  });
  const submitting = useSelector(form.store, (state) => state.isSubmitting);
  return (
    <form.AppForm>
      <form.Dialog
        open
        onOpenChange={onOpenChange}
        title={t("create")}
        submitLabel={common("system.common.save")}
        contentClassName="sm:max-w-2xl"
      >
        <form.AppField name="recordNo">
          {(field) => (
            <field.Text
              label={t("recordNo")}
              placeholder="HT-2026-0186"
              required
              disabled={submitting}
            />
          )}
        </form.AppField>
        <div className="border-t pt-4">
          <FieldSet>
            <FieldLegend className="w-full">
              <span className="flex items-center gap-2">
                <HugeiconsIcon icon={PaperclipIcon} size={18} aria-hidden="true" />
                {t("supplements")}
                <span className="ml-auto text-sm font-normal text-muted-foreground">
                  {t("count", { count: supplements.items.length, max: supplements.maxFiles })}
                </span>
              </span>
            </FieldLegend>
            <Can
              permission={PERMISSIONS.SYSTEM_FILE_UPLOAD}
              fallback={
                <p className="text-sm text-muted-foreground">{common("showcase.cannotUpload")}</p>
              }
            >
              <AttachmentField field={supplements} disabled={submitting} />
            </Can>
          </FieldSet>
        </div>
      </form.Dialog>
    </form.AppForm>
  );
}

function RecordLookup({ recordNo, onOpen }: AttachmentExampleProps) {
  const t = useTranslations("showcase.attachmentExample");
  const client = useQueryClient();
  const form = useAdminForm({
    defaultValues: { recordNo: "" },
    ...formValidation(recordSchema),
    onSubmit: async ({ value, formApi }) => {
      const next = value.recordNo.trim();
      if (next === recordNo) {
        await invalidateQueryScope(client, INVALIDATE_SCOPES.attachmentExamples);
      } else {
        onOpen(next);
      }
      formApi.reset();
    },
  });
  return (
    <form.AppForm>
      <form.Form className="flex max-w-lg items-start gap-2">
        <form.AppField name="recordNo">
          {(field) => (
            <field.Text
              fieldClassName="min-w-0 flex-1"
              label={t("lookup")}
              placeholder="HT-2026-0186"
              required
            />
          )}
        </form.AppField>
        <Button className="mt-7" type="submit" variant="outline">
          {t("open")}
        </Button>
      </form.Form>
    </form.AppForm>
  );
}

function RecordDetail({ recordNo }: { recordNo: string }) {
  const t = useTranslations("showcase.attachmentExample");
  const query = $api.useQuery(
    "get",
    "/api/attachment-examples/{recordNo}",
    { params: { path: { recordNo } } },
    // 再次打开时重新校验记录权限和数据范围，避免先显示上次缓存的附件。
    { gcTime: 0, staleTime: 0, retry: false },
  );
  if (query.isError) {
    return (
      <QueryErrorAlert
        message={formatApiErrorMessage(query.error, t("loadFailed"))}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.isPending) {
    return <output className="text-sm text-muted-foreground">{t("loading")}</output>;
  }
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>
          <h2 className="wrap-anywhere">{query.data.recordNo}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <AttachmentList
          label={t("supplements")}
          files={query.data.supplements}
          requestDownload={(fileId) =>
            apiFetchClient.GET(
              "/api/attachment-examples/{recordNo}/{field}/{fileId}/download-url",
              {
                params: { path: { recordNo, field: "supplements", fileId } },
              },
            )
          }
        />
      </CardContent>
    </Card>
  );
}
