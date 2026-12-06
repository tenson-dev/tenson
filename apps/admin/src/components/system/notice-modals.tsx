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
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import {
  type JSONContent,
  RichTextEditor,
  RichTextViewer,
} from "@workspace/ui/components/rich-text-editor";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { formatDateTime } from "../../lib/date";
import { DictSelect, DictTag } from "../dict-tag";

export type NoticeItem = ApiComponents["schemas"]["NoticeItem"];

export const NOTICE_INVALIDATE_KEYS = [
  ["get", "/api/notices"],
  ["get", "/api/notices/{id}"],
  ["get", "/api/notices/inbox"],
  ["get", "/api/notices/inbox/{id}"],
] as const;

export function NoticeFormDialog({
  open,
  editing,
  onOpenChange,
}: {
  open: boolean;
  editing: NoticeItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [title, setTitle] = useState(editing?.title ?? "");
  const [noticeType, setNoticeType] = useState<NoticeType>(
    editing?.noticeType ?? NOTICE_TYPES.NOTICE,
  );
  const [content, setContent] = useState<JSONContent>(editing?.content ?? EMPTY_RICH_TEXT_DOC);
  const action = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    let document: RichTextDoc;
    try {
      document = validateAndSanitizeRichTextDoc(content);
    } catch (error) {
      if (error instanceof RichTextValidationError) {
        toast.error(error.message);
        return;
      }
      throw error;
    }
    const body = { title: title.trim(), noticeType, content: document };
    const ok = editing
      ? await action.run(
          () =>
            apiFetchClient.PATCH("/api/notices/{id}", {
              params: { path: { id: editing.id } },
              body,
            }),
          {
            fallbackError: "更新通知公告失败",
            successMessage: "通知公告已保存",
            invalidateKeys: NOTICE_INVALIDATE_KEYS,
          },
        )
      : await action.run(
          () =>
            apiFetchClient.POST("/api/notices", {
              body,
            }),
          {
            fallbackError: "创建草稿失败",
            successMessage: "通知公告草稿已创建，确认后可点击「发布」推送给全员",
            invalidateKeys: NOTICE_INVALIDATE_KEYS,
          },
        );

    if (ok && mountedRef.current) {
      onOpenChange(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && action.pending) return;
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{editing ? "编辑通知公告" : "起草通知公告"}</DialogTitle>
          <DialogDescription>
            支持标题、列表、粗斜体、链接、代码块与表格；正文以结构化 Tiptap JSON 存储并经服务端严格
            AST 白名单校验。
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_180px]">
            <div className="space-y-1.5">
              <label className="text-xs font-medium" htmlFor="notice-title">
                标题 *
              </label>
              <input
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                id="notice-title"
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="例如：系统本周六凌晨例行维护通知"
                required
                value={title}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium" htmlFor="notice-type">
                公告类型 *
              </label>
              <DictSelect
                className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                code={DICT_CODES.NOTICE_TYPE}
                id="notice-type"
                onChange={(nextType) => {
                  if (nextType === NOTICE_TYPES.NOTICE || nextType === NOTICE_TYPES.ANNOUNCEMENT) {
                    setNoticeType(nextType);
                  }
                }}
                value={noticeType}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium">公告正文</span>
            <RichTextEditor
              disabled={action.pending}
              label="公告正文富文本编辑器"
              onChange={setContent}
              placeholder="输入正文，或键入 / 插入内容…"
              value={content}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              disabled={action.pending}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button disabled={action.pending} size="sm" type="submit">
              {action.pending ? "保存中..." : editing ? "保存修改" : "保存为草稿"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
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
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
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

        <div className="min-h-32 rounded-lg border bg-muted/10 p-4">
          {loading ? (
            <div className="space-y-2 py-4">
              <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
              <div className="h-4 w-full animate-pulse rounded bg-muted" />
              <div className="h-4 w-4/5 animate-pulse rounded bg-muted" />
            </div>
          ) : error ? (
            <div className="space-y-2 py-6 text-center text-sm text-destructive">
              <p>加载公告正文失败</p>
              {onRetry ? (
                <Button onClick={onRetry} size="xs" type="button" variant="outline">
                  重试
                </Button>
              ) : null}
            </div>
          ) : notice ? (
            <RichTextViewer content={notice.content} />
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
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
