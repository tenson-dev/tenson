import { PaperclipIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import {
  ATTACHMENT_EXAMPLE_FIELDS,
  attachmentExampleRecordNoSchema,
  PERMISSIONS,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import { FieldLegend, FieldSet } from "@workspace/ui/components/field";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api, apiFetchClient } from "../lib/api";
import { useApiAction } from "../lib/api-action";
import { formatApiErrorMessage } from "../lib/api-error";
import { useAttachmentQueryOptions } from "../lib/attachment-query";
import { useHasPermission } from "../lib/authz";
import { useConfirmAction } from "../lib/confirm-action";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../lib/query-keys";
import { formValidation, useAdminForm } from "./admin-form";
import { AttachmentField, useAttachmentField } from "./attachment-field";
import { AttachmentList } from "./attachment-list";
import { Can } from "./can";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { QueryErrorAlert } from "./query-error-alert";
import { AdminPage } from "./server-data-table";

interface AttachmentExampleProps {
  recordNo?: string;
  onOpen: (recordNo: string | undefined) => void;
}

type ExampleRecord = ApiComponents["schemas"]["AttachmentExampleDetail"];
type FieldName = keyof typeof ATTACHMENT_EXAMPLE_FIELDS;
const fieldNames = Object.keys(ATTACHMENT_EXAMPLE_FIELDS) as FieldName[];

function downloadFor(recordNo: string, field: FieldName) {
  return (fileId: number) =>
    apiFetchClient.GET("/api/attachment-examples/{recordNo}/{field}/{fileId}/download-url", {
      params: { path: { recordNo, field, fileId } },
    });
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
            <RecordDialog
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
        {recordNo && <RecordDetail recordNo={recordNo} onDeleted={() => onOpen(undefined)} />}
      </Can>
    </AdminPage>
  );
}

function useExampleField(name: FieldName, record?: ExampleRecord) {
  return useAttachmentField({
    ...ATTACHMENT_EXAMPLE_FIELDS[name],
    saved: record && { files: record[name], requestDownload: downloadFor(record.recordNo, name) },
  });
}

function RecordDialog({
  record,
  onOpenChange,
  onSaved,
}: {
  record?: ExampleRecord;
  onOpenChange: (open: boolean) => void;
  onSaved: (recordNo: string) => void;
}) {
  const t = useTranslations("showcase.attachmentExample");
  const common = useTranslations();
  const canUpload = useHasPermission(PERMISSIONS.SYSTEM_FILE_UPLOAD);
  const fields = {
    body: useExampleField("body", record),
    supplements: useExampleField("supplements", record),
  };
  const action = useApiAction();
  const form = useAdminForm({
    defaultValues: { recordNo: record?.recordNo ?? "" },
    ...formValidation(recordSchema),
    onSubmit: async ({ value }) => {
      const [body, supplements] = await Promise.all([
        fields.body.prepare(),
        fields.supplements.prepare(),
      ]);
      if (body === null || supplements === null) return;
      const recordNo = value.recordNo.trim();
      await action.run(
        (api) =>
          record
            ? api.PATCH("/api/attachment-examples/{recordNo}", {
                params: { path: { recordNo } },
                body: {
                  ...(fields.body.changed && { body }),
                  ...(fields.supplements.changed && { supplements }),
                },
              })
            : api.POST("/api/attachment-examples", {
                body: { recordNo, body, supplements },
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
        title={t(record ? "edit" : "create")}
        submitDisabled={!!record && !fields.body.changed && !fields.supplements.changed}
        submitLabel={common(record ? "system.common.saveChanges" : "system.common.save")}
        contentClassName="sm:max-w-2xl"
      >
        <form.AppField name="recordNo">
          {(field) => (
            <field.Text
              label={t("recordNo")}
              placeholder="HT-2026-0186"
              required={!record}
              disabled={!!record || submitting}
            />
          )}
        </form.AppField>
        {fieldNames.map((name) => {
          const attachment = fields[name];
          return (
            <FieldSet key={name} className="min-w-0 gap-3 border-t pt-4">
              <FieldLegend className="w-full">
                <span className="flex items-center gap-2">
                  <HugeiconsIcon icon={PaperclipIcon} size={18} aria-hidden="true" />
                  {t(name)}
                  <span className="ml-auto text-sm font-normal text-muted-foreground">
                    {t("count", { count: attachment.count, max: attachment.maxFiles })}
                  </span>
                </span>
              </FieldLegend>
              <AttachmentField field={attachment} disabled={submitting} />
            </FieldSet>
          );
        })}
        {!canUpload && (
          <p className="text-sm text-muted-foreground">{common("showcase.cannotUpload")}</p>
        )}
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

function RecordDetail({ recordNo, onDeleted }: { recordNo: string; onDeleted: () => void }) {
  const remove = useConfirmAction<string>();
  const t = useTranslations("showcase.attachmentExample");
  const common = useTranslations("system.common");
  const [editing, setEditing] = useState<ExampleRecord>();
  const query = $api.useQuery(
    "get",
    "/api/attachment-examples/{recordNo}",
    { params: { path: { recordNo } } },
    useAttachmentQueryOptions(),
  );
  if (query.isError) {
    return (
      <QueryErrorAlert
        message={formatApiErrorMessage(query.error, t("loadFailed"))}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.isPending || (!editing && query.fetchStatus !== "idle")) {
    return <output className="text-sm text-muted-foreground">{t("loading")}</output>;
  }
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>
          <h2 className="wrap-anywhere">{query.data.recordNo}</h2>
        </CardTitle>
        <CardAction className="flex gap-2">
          <Can permission={PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE}>
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                // 提交的是整个字段的最终顺序。每次编辑前重读，避免用旧列表覆盖他人新增的附件。
                const latest = await query.refetch();
                if (latest.isSuccess) setEditing(latest.data);
              }}
            >
              {common("edit")}
            </Button>
            {editing?.recordNo === recordNo && (
              <RecordDialog
                record={editing}
                onOpenChange={() => setEditing(undefined)}
                onSaved={() => setEditing(undefined)}
              />
            )}
          </Can>
          <Can permission={PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE}>
            <Button variant="destructive" size="sm" onClick={() => remove.request(recordNo)}>
              {common("delete")}
            </Button>
            <ConfirmActionDialog
              controller={remove}
              title={t("deleteTitle")}
              description={(number) => t("deleteDescription", { recordNo: number })}
              confirmText={common("deleteConfirm")}
              onConfirm={(number, run) =>
                run(
                  (api) =>
                    api.DELETE("/api/attachment-examples/{recordNo}", {
                      params: { path: { recordNo: number } },
                    }),
                  {
                    fallbackError: t("deleteFailed"),
                    successMessage: t("deleted"),
                    // 删除后即将离开该记录，只刷新文件管理，避免重新请求已删除的记录。
                    invalidateKeys: INVALIDATE_SCOPES.files,
                    onSuccess: onDeleted,
                  },
                )
              }
            />
          </Can>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-5">
        {fieldNames.map((name) => (
          <AttachmentList
            key={name}
            label={t(name)}
            files={query.data[name]}
            requestDownload={downloadFor(recordNo, name)}
          />
        ))}
      </CardContent>
    </Card>
  );
}
