import { lazyRouteComponent } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import {
  DICT_CODES,
  EMPTY_RICH_TEXT_DOC,
  NOTICE_TYPES,
  NOTICE_TYPE_VALUES,
  type NoticeType,
  RichTextValidationError,
  validateAndSanitizeRichTextDoc,
  validationMessage,
} from "@workspace/shared";
import type { JSONContent } from "@workspace/ui/blocks/rich-text-editor";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Suspense } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useDict } from "../../lib/dict";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm, useDialogFormAction } from "../admin-form";
import { DictSelect } from "../dict-tag";

export type NoticeItem = ApiComponents["schemas"]["NoticeItem"];

const RichTextEditor = lazyRouteComponent(
  () => import("@workspace/ui/blocks/rich-text-editor"),
  "RichTextEditor",
);

export function preloadNoticeEditor() {
  void RichTextEditor.preload?.();
}

const noticeFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, validationMessage("validation.noticeTitleRequired"))
    .max(200, validationMessage("validation.noticeTitleMax")),
  noticeType: z.enum(NOTICE_TYPE_VALUES),
  content: z.custom<JSONContent>().superRefine((val, ctx) => {
    try {
      validateAndSanitizeRichTextDoc(val);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message:
          error instanceof RichTextValidationError
            ? error.messageKey
            : validationMessage("validation.noticeBodyInvalid"),
        params: error instanceof RichTextValidationError ? error.messageParams : undefined,
      });
    }
  }),
});

export interface NoticeFormDialogProps {
  open: boolean;
  editing: NoticeItem | null;
  onOpenChange: (open: boolean) => void;
}

export function NoticeFormDialog(props: NoticeFormDialogProps) {
  const { items, isLoading } = useDict(DICT_CODES.NOTICE_TYPE);
  if (!props.open || (!props.editing && isLoading)) return null;
  const configured = items.find((item) => item.isDefault);
  const defaultType = noticeFormSchema.shape.noticeType.safeParse(configured?.value);
  return (
    <NoticeFormDialogBody
      {...props}
      initialType={props.editing?.noticeType ?? defaultType.data ?? NOTICE_TYPES.NOTICE}
    />
  );
}

function NoticeFormDialogBody({
  open,
  editing,
  onOpenChange,
  initialType,
}: NoticeFormDialogProps & { initialType: NoticeType }) {
  const tSystem = useTranslations("system");
  const action = useDialogFormAction(() => onOpenChange(false));

  const form = useAdminForm({
    defaultValues: {
      title: editing?.title ?? "",
      noticeType: initialType,
      content: (editing?.content ?? EMPTY_RICH_TEXT_DOC) as JSONContent,
    },
    ...formValidation(noticeFormSchema),
    onSubmit: async ({ value }) => {
      const document = validateAndSanitizeRichTextDoc(value.content);
      const body = { title: value.title.trim(), noticeType: value.noticeType, content: document };

      if (editing) {
        await action.run(
          (api) =>
            api.PATCH("/api/notices/{id}", {
              params: { path: { id: editing.id } },
              body,
            }),
          {
            fallbackError: tSystem("notices.updateFailed"),
            successMessage: tSystem("notices.updated"),
            invalidateKeys: INVALIDATE_SCOPES.notices,
          },
        );
        return;
      }

      await action.run(
        (api) =>
          api.POST("/api/notices", {
            body,
          }),
        {
          fallbackError: tSystem("notices.draftFailed"),
          successMessage: tSystem("notices.draftCreated"),
          invalidateKeys: INVALIDATE_SCOPES.notices,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-4xl"
        description={tSystem("notices.editorHelp")}
        onOpenChange={onOpenChange}
        open={open}
        submitLabel={editing ? tSystem("common.saveChanges") : tSystem("notices.saveDraft")}
        title={editing ? tSystem("notices.edit") : tSystem("notices.draft")}
      >
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_180px]">
          <form.AppField name="title">
            {(field) => (
              <field.Text
                label={tSystem("notices.titleField")}
                labelClassName="text-xs"
                required
                id="notice-title"
                maxLength={200}
                placeholder={tSystem("notices.titleExample")}
              />
            )}
          </form.AppField>

          <form.AppField name="noticeType">
            {(field) => (
              <field.Control
                id="notice-type"
                label={tSystem("notices.type")}
                labelClassName="text-xs"
              >
                {(attrs) => (
                  <DictSelect
                    {...attrs}
                    code={DICT_CODES.NOTICE_TYPE}
                    onChange={(nextType) => {
                      const choice = noticeFormSchema.shape.noticeType.safeParse(nextType);
                      if (choice.success) field.handleChange(choice.data);
                    }}
                    value={field.state.value}
                  />
                )}
              </field.Control>
            )}
          </form.AppField>
        </div>

        <form.AppField name="content">
          {(field) => (
            <field.Control
              group
              required
              label={tSystem("notices.content")}
              labelClassName="text-xs"
            >
              {() => (
                <Suspense fallback={<Skeleton className="h-64 w-full" />}>
                  <RichTextEditor
                    disabled={action.pending}
                    label={tSystem("notices.editorLabel")}
                    onChange={field.handleChange}
                    placeholder={tSystem("notices.contentPlaceholder")}
                    value={field.state.value}
                  />
                </Suspense>
              )}
            </field.Control>
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
