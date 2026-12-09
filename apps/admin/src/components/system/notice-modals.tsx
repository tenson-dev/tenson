import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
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
import { Field, FieldError, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { formatDateTime } from "../../lib/date";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { DictSelect, DictTag } from "../dict-tag";
import { FormDialog } from "../form-dialog";
import { QueryErrorAlert } from "../query-error-alert";

export type NoticeItem = ApiComponents["schemas"]["NoticeItem"];

const noticeFormSchema = z.object({
  title: z.string().trim().min(1, "请输入公告标题").max(200, "公告标题不能超过 200 个字符"),
  noticeType: z.enum([NOTICE_TYPES.NOTICE, NOTICE_TYPES.ANNOUNCEMENT]),
  content: z.custom<JSONContent>().superRefine((val, ctx) => {
    try {
      validateAndSanitizeRichTextDoc(val);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: error instanceof RichTextValidationError ? error.message : "公告正文格式无效",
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
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel className="text-xs" htmlFor="notice-title" required>
                  标题
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="notice-title"
                  maxLength={200}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如：系统本周六凌晨例行维护通知"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="noticeType">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel className="text-xs" htmlFor="notice-type" required>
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
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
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
                {notice.status === NOTICE_STATUSES.PUBLISHED ? "已发布" : "草稿"}
              </DictBadge>
            ) : null}
            {notice?.isRead === true ? (
              <DictBadge variant="secondary">已读</DictBadge>
            ) : notice?.isRead === false ? (
              <DictBadge variant="warning">未读</DictBadge>
            ) : null}
          </div>
          <DialogTitle className="pt-1 text-lg">{notice?.title ?? "公告详情"}</DialogTitle>
          <DialogDescription>
            {notice ? (
              <span>
                发布人：{notice.createdByName ?? "系统"}
                {" · "}
                {notice.publishedAt
                  ? `发布时间：${formatDateTime(notice.publishedAt)}`
                  : "尚未发布（草稿预览）"}
              </span>
            ) : error ? (
              "公告内容加载失败，可能已被撤回或删除"
            ) : (
              "正在加载公告正文..."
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
            <QueryErrorAlert message="加载公告正文失败" onRetry={onRetry} />
          ) : notice ? (
            <RichTextViewer content={notice.content} />
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 pt-2">
          <div className="text-xs text-muted-foreground">
            {notice?.readAt ? `已读时间：${formatDateTime(notice.readAt)}` : null}
          </div>
          <div className="flex items-center gap-2">
            {onMarkRead && notice && notice.isRead === false ? (
              <Button disabled={markingRead} onClick={onMarkRead} size="sm" type="button">
                {markingRead ? "标记中..." : "标记为已读"}
              </Button>
            ) : null}
            <Button
              disabled={markingRead}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              关闭
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
