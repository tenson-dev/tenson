import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import {
  DICT_CODES,
  EMPTY_RICH_TEXT_DOC,
  NOTICE_STATUSES,
  NOTICE_TYPES,
  type NoticeType,
  type RichTextDoc,
  RichTextValidationError,
  validateAndSanitizeRichTextDoc,
} from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import {
  type JSONContent,
  RichTextEditor,
  RichTextViewer,
} from "@workspace/ui/blocks/rich-text-editor";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Field, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { useAdminDateTime } from "../../lib/date";
import { isFieldInvalid } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { DictSelect, DictTag } from "../dict-tag";
import { FormDialog } from "../form-dialog";
import { FormFieldError } from "../form-field-error";
import { QueryErrorAlert } from "../query-error-alert";
import { TextFormField } from "../text-form-field";

export type NoticeItem = ApiComponents["schemas"]["NoticeItem"];

const noticeFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, validationMessage("validation.noticeTitleRequired"))
    .max(200, validationMessage("validation.noticeTitleMax")),
  noticeType: z.enum([NOTICE_TYPES.NOTICE, NOTICE_TYPES.ANNOUNCEMENT]),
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
  if (!props.open) return null;
  return <NoticeFormDialogBody {...props} key={props.editing?.id ?? "create"} />;
}

function NoticeFormDialogBody({ open, editing, onOpenChange }: NoticeFormDialogProps) {
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      title: editing?.title ?? "",
      noticeType: (editing?.noticeType ?? NOTICE_TYPES.NOTICE) as NoticeType,
      content: (editing?.content ?? EMPTY_RICH_TEXT_DOC) as JSONContent,
    },
    validators: {
      onSubmit: noticeFormSchema,
    },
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
            fallbackError: "更新通知公告失败",
            successMessage: "通知公告已保存",
            invalidateKeys: INVALIDATE_SCOPES.notices,
            onSuccess: () => onOpenChange(false),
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
          fallbackError: "创建草稿失败",
          successMessage: "通知公告草稿已创建，确认后可点击「发布」推送给全员",
          invalidateKeys: INVALIDATE_SCOPES.notices,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-4xl"
      description="支持标题、列表、粗斜体、链接、代码块与表格；正文以结构化 Tiptap JSON 存储并经服务端严格 AST 白名单校验。"
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel={editing ? "保存修改" : "保存为草稿"}
      title={editing ? "编辑通知公告" : "起草通知公告"}
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_180px]">
        <form.Field name="title">
          {(field) => (
            <TextFormField
              field={field}
              label="标题"
              labelClassName="text-xs"
              required
              id="notice-title"
              maxLength={200}
              placeholder="例如：系统本周六凌晨例行维护通知"
            />
          )}
        </form.Field>

        <form.Field name="noticeType">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel className="text-xs" htmlFor="notice-type">
                公告类型
              </FieldLabel>
              <DictSelect
                code={DICT_CODES.NOTICE_TYPE}
                id="notice-type"
                onChange={(nextType) => {
                  if (nextType === NOTICE_TYPES.NOTICE || nextType === NOTICE_TYPES.ANNOUNCEMENT) {
                    field.handleChange(nextType);
                  }
                }}
                value={field.state.value}
              />
            </Field>
          )}
        </form.Field>
      </div>

      <form.Field name="content">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldTitle className="text-xs" required>
                公告正文
              </FieldTitle>
              <RichTextEditor
                disabled={action.pending}
                label="公告正文富文本编辑器"
                onChange={(next) => field.handleChange(next)}
                placeholder="输入正文，或键入 / 插入内容…"
                value={field.state.value}
              />
              {invalid ? (
                <FormFieldError
                  className="text-xs"
                  errors={field.state.meta.errors}
                  value={field.state.value}
                />
              ) : null}
            </Field>
          );
        }}
      </form.Field>
    </FormDialog>
  );
}

export interface NoticePreviewPayload {
  id: number;
  title: string;
  noticeType: NoticeType;
  content: RichTextDoc;
  status?: "draft" | "published";
  publishedAt: string | null;
  createdByName: string | null;
  isRead?: boolean;
  readAt?: string | null;
}

export function NoticePreviewDialog({
  open,
  notice,
  loading = false,
  error = false,
  onRetry,
  onOpenChange,
  onMarkRead,
  markingRead = false,
}: {
  open: boolean;
  notice: NoticePreviewPayload | null;
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  onOpenChange: (open: boolean) => void;
  onMarkRead?: () => void;
  markingRead?: boolean;
}) {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("notice");
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && markingRead) return;
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-3xl">
        <DialogHeader className="shrink-0 pr-8">
          <div className="flex flex-wrap items-center gap-2">
            {notice ? <DictTag code={DICT_CODES.NOTICE_TYPE} value={notice.noticeType} /> : null}
            {notice?.status ? (
              <DictBadge
                variant={notice.status === NOTICE_STATUSES.PUBLISHED ? "success" : "secondary"}
              >
                {notice.status === NOTICE_STATUSES.PUBLISHED ? t("published") : t("draft")}
              </DictBadge>
            ) : null}
            {notice?.isRead === true ? (
              <DictBadge variant="secondary">{t("read")}</DictBadge>
            ) : notice?.isRead === false ? (
              <DictBadge variant="warning">{t("unread")}</DictBadge>
            ) : null}
          </div>
          <DialogTitle className="pt-1 text-lg">{notice?.title ?? t("details")}</DialogTitle>
          <DialogDescription>
            {notice ? (
              <span>
                {t("author", { name: notice.createdByName ?? t("system") })}
                {" · "}
                {notice.publishedAt
                  ? t("publishedAt", { date: formatDateTime(notice.publishedAt) })
                  : t("notPublished")}
              </span>
            ) : error ? (
              t("detailFailedDescription")
            ) : (
              t("detailLoading")
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border bg-muted/10 p-4">
          {loading ? (
            <div className="space-y-2 py-4">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          ) : error ? (
            <QueryErrorAlert message={t("detailFailed")} onRetry={onRetry} />
          ) : notice ? (
            <RichTextViewer content={notice.content} />
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 pt-2">
          <div className="text-xs text-muted-foreground">
            {notice?.readAt ? t("readAt", { date: formatDateTime(notice.readAt) }) : null}
          </div>
          <div className="flex items-center gap-2">
            {onMarkRead && notice && notice.isRead === false ? (
              <Button disabled={markingRead} onClick={onMarkRead} size="sm" type="button">
                {markingRead ? t("marking") : t("markAsRead")}
              </Button>
            ) : null}
            <Button
              disabled={markingRead}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("close")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
