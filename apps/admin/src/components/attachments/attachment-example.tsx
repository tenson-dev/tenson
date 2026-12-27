import { PaperclipIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import {
  ATTACHMENT_EXAMPLE_FIELDS,
  attachmentExampleRecordNoSchema,
  FILE_SELECTION_PERMISSIONS,
  PERMISSIONS,
  validationMessage,
} from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@tenson/ui/components/card";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api/api-action";
import { formatApiErrorMessage } from "../../lib/api/api-error";
import { $api, apiFetchClient } from "../../lib/api/client";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../lib/api/query-keys";
import { useAttachmentQueryOptions } from "../../lib/attachments/query";
import { useHasPermission } from "../../lib/auth/authz";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { Can } from "../auth/can";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { formValidation, useAdminForm } from "../form/admin-form";
import { AdminPage } from "../table/server-data-table";
import { AttachmentField, type AttachmentValue, useAttachmentField } from "./attachment-field";
import { AttachmentList } from "./attachment-list";
import type { FileAccess } from "./file-preview";

interface AttachmentExampleProps {
  recordNo?: string;
  onOpen: (recordNo: string | undefined) => void;
}

type ExampleRecord = ApiComponents["schemas"]["AttachmentExampleDetail"];
type FieldName = keyof typeof ATTACHMENT_EXAMPLE_FIELDS;
const fieldNames = Object.keys(ATTACHMENT_EXAMPLE_FIELDS) as FieldName[];

function accessFor(recordNo: string, field: FieldName): FileAccess {
  return {
    requestDownload: (fileId) =>
      apiFetchClient.GET("/api/attachment-examples/{recordNo}/{field}/{fileId}/download-url", {
        params: { path: { recordNo, field, fileId } },
      }),
    requestPreview: (fileId, signal) =>
      apiFetchClient.GET("/api/attachment-examples/{recordNo}/{field}/{fileId}/preview-url", {
        params: { path: { recordNo, field, fileId } },
        signal,
      }),
  };
}

const recordSchema = z.object({ recordNo: attachmentExampleRecordNoSchema });
const attachmentSchema = z
  .array(z.union([z.number(), z.file()]))
  .nullable()
  .refine((value) => value !== null, validationMessage("validation.attachmentUploadFailed"));
const editSchema = recordSchema.extend({ body: attachmentSchema, supplements: attachmentSchema });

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

function useExampleField(
  name: FieldName,
  record: ExampleRecord | undefined,
  onValueChange: (value: AttachmentValue) => void,
) {
  return useAttachmentField({
    ...ATTACHMENT_EXAMPLE_FIELDS[name],
    onValueChange,
    saved: record && { files: record[name], ...accessFor(record.recordNo, name) },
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
  const canSelect = useHasPermission(FILE_SELECTION_PERMISSIONS);
  const action = useApiAction();
  const initial = (name: FieldName) => record?.[name].map(({ id }) => id) ?? [];
  const defaultValues: z.input<typeof editSchema> = {
    recordNo: record?.recordNo ?? "",
    body: initial("body"),
    supplements: initial("supplements"),
  };
  const form = useAdminForm({
    defaultValues,
    ...formValidation(editSchema),
    onSubmit: async ({ value, formApi }): Promise<void> => {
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
                  expected: {
                    ...(fields.body.changed && { body: initial("body") }),
                    ...(fields.supplements.changed && { supplements: initial("supplements") }),
                  },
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
          onSuccess: () => {
            // Navigation can run before the dialog unmounts and unregisters its dirty check.
            formApi.reset(value);
            onSaved(recordNo);
          },
        },
      );
    },
  });
  const fields = {
    body: useExampleField("body", record, (value) => form.setFieldValue("body", value)),
    supplements: useExampleField("supplements", record, (value) =>
      form.setFieldValue("supplements", value),
    ),
  };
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
              placeholder={t("recordNoExample")}
              required={!record}
              disabled={!!record || submitting}
            />
          )}
        </form.AppField>
        {fieldNames.map((name) => {
          const attachment = fields[name];
          if (record?.restrictedFields?.includes(name)) {
            return (
              <AttachmentList
                key={name}
                label={t(name)}
                files={record[name]}
                restricted
                {...accessFor(record.recordNo, name)}
              />
            );
          }
          return (
            <form.AppField key={name} name={name}>
              {(field) => (
                <field.Control
                  group
                  fieldClassName="min-w-0 gap-3 border-t pt-4"
                  labelClassName="text-base"
                  label={
                    <>
                      <HugeiconsIcon icon={PaperclipIcon} size={18} aria-hidden="true" />
                      {t(name)}
                    </>
                  }
                  labelAction={
                    <span className="text-sm text-muted-foreground">
                      {t("count", { count: attachment.count, max: attachment.maxFiles })}
                    </span>
                  }
                >
                  {() => (
                    <AttachmentField
                      field={attachment}
                      disabled={submitting}
                      queryCandidates={
                        ATTACHMENT_EXAMPLE_FIELDS[name].allowFileSelection
                          ? (query) =>
                              $api.queryOptions(
                                "get",
                                "/api/attachment-examples/{field}/candidates",
                                {
                                  params: {
                                    path: { field: name },
                                    query: { ...query, recordNo: record?.recordNo },
                                  },
                                },
                              )
                          : undefined
                      }
                    />
                  )}
                </field.Control>
              )}
            </form.AppField>
          );
        })}
        {!canUpload && !canSelect && (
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
              placeholder={t("recordNoExample")}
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
                // 以本次打开时的记录为基准。编辑期间后台刷新不能改变提交时的预期顺序。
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
            restricted={query.data.restrictedFields?.includes(name)}
            {...accessFor(recordNo, name)}
          />
        ))}
      </CardContent>
    </Card>
  );
}
