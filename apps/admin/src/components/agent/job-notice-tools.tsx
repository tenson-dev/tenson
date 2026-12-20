import { Link } from "@tanstack/react-router";
import type { InterruptProps, ToolProps } from "@tenson/agent/ui";
import {
  NOTICE_TYPES,
  type NoticeType,
  noticeDraftResultMetadataSchema,
  PERMISSIONS,
  scheduledJobRunResultMetadataSchema,
} from "@tenson/shared";
import { HitlApprovalCard } from "@tenson/ui/blocks/hitl-approval-card";
import { Badge } from "@tenson/ui/components/badge";
import { Field, FieldLabel, FieldTitle } from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { Textarea } from "@tenson/ui/components/textarea";
import { useId, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";

import type { copilotClient } from "../../lib/agent-client";
import { useHasPermission } from "../../lib/authz";

type CopilotOptions = ReturnType<typeof copilotClient>;

function AuditTraceLink({ interruptId }: { interruptId: string }) {
  const t = useTranslations("shell.copilot");
  const canTrace = useHasPermission(PERMISSIONS.LOG_AUDIT_LIST);
  return (
    <span className="block text-xs wrap-anywhere text-muted-foreground select-all">
      {canTrace ? (
        <Link className="underline" to="/logs/audit" search={{ actorType: "agent", interruptId }}>
          {t("approvalId", { id: interruptId })}
        </Link>
      ) : (
        t("approvalId", { id: interruptId })
      )}
    </span>
  );
}

export function ScheduledJobRunApproval({
  interrupt,
}: InterruptProps<CopilotOptions, "triggerScheduledJobRun">) {
  const t = useTranslations("shell.copilot");
  const noteId = useId();
  const rejectReasonId = useId();
  const original = interrupt.originalArgs;
  const [note, setNote] = useState(original.reason ?? "");
  const [rejectReason, setRejectReason] = useState("");
  const disabled = !interrupt.canResolve || !["pending", "error"].includes(interrupt.status);
  const trimmedNote = note.trim();
  const changed = trimmedNote !== (original.reason ?? "");
  const trimmedReject = rejectReason.trim();

  return (
    <HitlApprovalCard
      title={t("jobRun.review")}
      submitLabel={t("approve")}
      cancelLabel={t("reject")}
      disabled={disabled}
      changes={[{ label: t("jobRun.note"), before: original.reason ?? "", after: trimmedNote }]}
      onCancel={() =>
        interrupt.resolveInterrupt(false, {
          payload: trimmedReject ? { reason: trimmedReject } : {},
        })
      }
      onSubmit={() =>
        interrupt.resolveInterrupt(true, {
          payload: {},
          ...(changed && {
            editedArgs: {
              ...original,
              ...(trimmedNote ? { reason: trimmedNote } : { reason: undefined }),
            },
          }),
        })
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">{t("jobRun.job")}</dt>
        <dd className="font-medium wrap-anywhere">
          {original.jobName} (#{original.jobId})
        </dd>
        {original.jobGroup && (
          <>
            <dt className="text-muted-foreground">{t("jobRun.group")}</dt>
            <dd className="wrap-anywhere">{original.jobGroup}</dd>
          </>
        )}
        {original.handlerKey && (
          <>
            <dt className="text-muted-foreground">{t("jobRun.handler")}</dt>
            <dd className="font-mono break-all">{original.handlerKey}</dd>
          </>
        )}
      </dl>
      <p className="text-xs text-muted-foreground">{t("jobRun.warning")}</p>
      <Field>
        <FieldLabel htmlFor={noteId}>{t("jobRun.note")}</FieldLabel>
        <Input
          id={noteId}
          disabled={disabled}
          maxLength={200}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={rejectReasonId}>{t("decisionReason")}</FieldLabel>
        <Input
          id={rejectReasonId}
          disabled={disabled}
          maxLength={200}
          value={rejectReason}
          onChange={(event) => setRejectReason(event.target.value)}
        />
      </Field>
      <p className="text-xs wrap-anywhere text-muted-foreground select-all">
        {t("approvalId", { id: interrupt.id })}
      </p>
    </HitlApprovalCard>
  );
}

export function ScheduledJobRunResult({
  result,
}: ToolProps<CopilotOptions, "triggerScheduledJobRun">) {
  const t = useTranslations("shell.copilot");
  if (!result || result.state === "streaming") return null;
  if (result.outcome === "denied") return <p>{t("jobRun.declined")}</p>;
  const meta = scheduledJobRunResultMetadataSchema.safeParse(result.metadata).data;
  const interruptId = meta?.interruptId;
  if (typeof interruptId !== "string") return <p>{t("failed")}</p>;
  return (
    <p>
      {t("jobRun.queued", { name: meta?.jobName ?? "", id: meta?.jobId ?? 0 })}{" "}
      <AuditTraceLink interruptId={interruptId} />
    </p>
  );
}

export type NoticeDraftApprovalProps =
  | (InterruptProps<CopilotOptions, "createNoticeDraft"> & { mode: "create" })
  | (InterruptProps<CopilotOptions, "updateNoticeDraft"> & { mode: "update" });

export function NoticeDraftApproval(props: NoticeDraftApprovalProps) {
  const { interrupt, mode } = props;
  const t = useTranslations("shell.copilot");
  const { dateTime } = useFormatter();
  const titleId = useId();
  const typeLabelId = useId();
  const contentId = useId();
  const rejectReasonId = useId();
  const original = interrupt.originalArgs;
  const initialNoticeType: NoticeType = original.noticeType ?? NOTICE_TYPES.NOTICE;
  const [title, setTitle] = useState(original.title);
  const [noticeType, setNoticeType] = useState<NoticeType>(initialNoticeType);
  const [content, setContent] = useState(original.content);
  const [rejectReason, setRejectReason] = useState("");

  const disabled = !interrupt.canResolve || !["pending", "error"].includes(interrupt.status);
  const trimmedTitle = title.trim();
  const trimmedContent = content.trim();
  const trimmedReject = rejectReason.trim();
  const invalid = !trimmedTitle || !trimmedContent;
  const changed =
    trimmedTitle !== original.title ||
    noticeType !== initialNoticeType ||
    trimmedContent !== original.content;

  const beforeTitle =
    props.mode === "update"
      ? (props.interrupt.originalArgs.currentTitle ?? original.title)
      : original.title;
  const beforeNoticeType: NoticeType =
    props.mode === "update"
      ? (props.interrupt.originalArgs.currentNoticeType ?? initialNoticeType)
      : initialNoticeType;
  const beforeContent =
    props.mode === "update"
      ? (props.interrupt.originalArgs.currentContent ?? original.content)
      : original.content;

  const typeLabel = (value: NoticeType) =>
    t(
      value === NOTICE_TYPES.ANNOUNCEMENT
        ? "noticeDraft.typeAnnouncement"
        : "noticeDraft.typeNotice",
    );

  return (
    <HitlApprovalCard
      title={t(mode === "create" ? "noticeDraft.createReview" : "noticeDraft.updateReview")}
      badge={<Badge variant="secondary">{t("noticeDraft.draftBadge")}</Badge>}
      submitLabel={t("approve")}
      cancelLabel={t("reject")}
      disabled={disabled}
      invalid={invalid}
      changes={[
        { label: t("noticeDraft.title"), before: beforeTitle, after: trimmedTitle },
        {
          label: t("noticeDraft.type"),
          before: typeLabel(beforeNoticeType),
          after: typeLabel(noticeType),
        },
        { label: t("noticeDraft.content"), before: beforeContent, after: trimmedContent },
      ]}
      onCancel={() =>
        interrupt.resolveInterrupt(false, {
          payload: trimmedReject ? { reason: trimmedReject } : {},
        })
      }
      onSubmit={() => {
        if (invalid) return;
        const fields = { title: trimmedTitle, noticeType, content: trimmedContent };
        if (props.mode === "create") {
          props.interrupt.resolveInterrupt(true, {
            payload: {},
            ...(changed && { editedArgs: fields }),
          });
        } else {
          const orig = props.interrupt.originalArgs;
          props.interrupt.resolveInterrupt(true, {
            payload: {},
            ...(changed && {
              editedArgs: {
                noticeId: orig.noticeId,
                expectedUpdatedAt: orig.expectedUpdatedAt,
                ...(orig.currentTitle !== undefined ? { currentTitle: orig.currentTitle } : {}),
                ...(orig.currentNoticeType !== undefined
                  ? { currentNoticeType: orig.currentNoticeType }
                  : {}),
                ...(orig.currentContent !== undefined
                  ? { currentContent: orig.currentContent }
                  : {}),
                ...fields,
              },
            }),
          });
        }
      }}
    >
      {props.mode === "update" && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">{t("noticeDraft.targetNotice")}</dt>
          <dd className="font-medium wrap-anywhere">
            {props.interrupt.originalArgs.currentTitle
              ? `${props.interrupt.originalArgs.currentTitle} (#${props.interrupt.originalArgs.noticeId})`
              : `#${props.interrupt.originalArgs.noticeId}`}
          </dd>
          <dt className="text-muted-foreground">{t("noticeDraft.version")}</dt>
          <dd className="tabular-nums">
            <time dateTime={props.interrupt.originalArgs.expectedUpdatedAt}>
              {dateTime(new Date(props.interrupt.originalArgs.expectedUpdatedAt), {
                dateStyle: "medium",
                timeStyle: "medium",
              })}
            </time>
          </dd>
        </dl>
      )}
      <p className="text-xs text-muted-foreground">{t("noticeDraft.draftWarning")}</p>
      <Field>
        <FieldLabel htmlFor={titleId} required>
          {t("noticeDraft.title")}
        </FieldLabel>
        <Input
          id={titleId}
          disabled={disabled}
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </Field>
      <Field>
        <FieldTitle id={typeLabelId}>{t("noticeDraft.type")}</FieldTitle>
        <SegmentedControl
          aria-labelledby={typeLabelId}
          disabled={disabled}
          value={noticeType}
          onValueChange={(next) => {
            if (next === NOTICE_TYPES.NOTICE || next === NOTICE_TYPES.ANNOUNCEMENT) {
              setNoticeType(next);
            }
          }}
          fullWidth
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value={NOTICE_TYPES.NOTICE}>
            {t("noticeDraft.typeNotice")}
          </SegmentedControlItem>
          <SegmentedControlItem value={NOTICE_TYPES.ANNOUNCEMENT}>
            {t("noticeDraft.typeAnnouncement")}
          </SegmentedControlItem>
        </SegmentedControl>
      </Field>
      <Field>
        <FieldLabel htmlFor={contentId} required>
          {t("noticeDraft.content")}
        </FieldLabel>
        <Textarea
          id={contentId}
          disabled={disabled}
          maxLength={10_000}
          rows={4}
          value={content}
          onChange={(event) => setContent(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={rejectReasonId}>{t("decisionReason")}</FieldLabel>
        <Input
          id={rejectReasonId}
          disabled={disabled}
          maxLength={200}
          value={rejectReason}
          onChange={(event) => setRejectReason(event.target.value)}
        />
      </Field>
      <p className="text-xs wrap-anywhere text-muted-foreground select-all">
        {t("approvalId", { id: interrupt.id })}
      </p>
    </HitlApprovalCard>
  );
}

export function NoticeDraftResult({
  result,
  mode,
}: {
  result: ToolProps<CopilotOptions, "createNoticeDraft">["result"];
  mode: "create" | "update";
}) {
  const t = useTranslations("shell.copilot");
  if (!result || result.state === "streaming") return null;
  if (result.outcome === "denied") return <p>{t("noticeDraft.declined")}</p>;
  const meta = noticeDraftResultMetadataSchema.safeParse(result.metadata).data;
  const interruptId = meta?.interruptId;
  if (typeof interruptId !== "string") return <p>{t("failed")}</p>;
  return (
    <p>
      {t(mode === "create" ? "noticeDraft.created" : "noticeDraft.updated", {
        title: meta?.title ?? "",
        id: meta?.noticeId ?? 0,
      })}{" "}
      <AuditTraceLink interruptId={interruptId} />
    </p>
  );
}
