import {
  Cancel01Icon,
  InformationCircleIcon,
  FolderOpenIcon,
  PlusSignIcon,
  Upload01Icon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { hashKey, useQuery } from "@tanstack/react-query";
import {
  AGENT_ATTACHMENT_READ_PERMISSIONS,
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  AGENT_CANDIDATE_SOURCES,
} from "@tenson/shared";
import { PromptInput } from "@tenson/ui/ai-elements/prompt-input";
import { FileTypeIcon } from "@tenson/ui/blocks/file-type-icon";
import { Button } from "@tenson/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@tenson/ui/components/dropdown-menu";
import { FileInput, createFileInputController } from "@tenson/ui/components/file-input";
import { Popover, PopoverContent, PopoverTrigger } from "@tenson/ui/components/popover";
import { Progress } from "@tenson/ui/components/progress";
import { cn } from "@tenson/ui/lib/utils";
import { createDialogController } from "@ui-sdk/react/dialog";
import { type ComponentProps, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { $api, apiFetchClient } from "../../../lib/api/client";
import { useAttachmentQueryOptions } from "../../../lib/attachments/query";
import { useAuthz, useHasPermission } from "../../../lib/auth/authz";
import { useAdminFormat } from "../../../lib/i18n/format";
import { FilePicker } from "../../attachments/file-picker";
import {
  type FileAccess,
  localPreview,
  storedPreview,
  useFilePreview,
} from "../../attachments/file-preview";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import type { SubmissionResult } from "../chat/submission";
import {
  appendDictationText,
  useVoiceDictation,
  VoiceDictationButton,
  VoiceDictationStatus,
} from "../chat/voice-dictation";
import {
  type AvailableAgentSkill,
  type SlashItem,
  type SlashSkillTrigger,
  type McpPrompt,
  PromptDialog,
  SelectedSkillChip,
  SlashSkillPopover,
  filterAvailableSkills,
  findSlashSkillTrigger,
  removeSlashTrigger,
} from "../skills/slash-skill-picker";
import {
  type AgentDraft,
  type AttachmentModelQuery,
  type ComposerSendOptions,
  type SendAttachments,
  draftFile,
  useAgentAttachmentQueue,
} from "./attachment-queue";
import { AttachmentThumbnail } from "./attachment-thumbnail";
import { PdfReadability } from "./pdf-readability";

function CandidateThumbnail({ source }: { source: NonNullable<ReturnType<typeof storedPreview>> }) {
  const t = useTranslations("shell.copilot");
  const image = useQuery({
    ...useAttachmentQueryOptions(),
    queryKey: ["attachment-thumbnail", source.id],
    queryFn: ({ signal }) => source.load(signal),
    staleTime: Infinity,
  });
  const shell = useTranslations("shell");
  if (image.isError)
    return (
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        className="relative z-10"
        title={t("thumbnailFailed")}
        aria-label={t("thumbnailFailed") + " " + shell("retry")}
        onClick={() => void image.refetch()}
      >
        <HugeiconsIcon aria-hidden="true" icon={RefreshIcon} />
      </Button>
    );
  return image.data ? (
    <AttachmentThumbnail image={image.data} />
  ) : (
    <FileTypeIcon fileName={source.name} size={28} />
  );
}

function DraftStatus({ draft, name }: { draft: AgentDraft; name: string }) {
  const t = useTranslations();
  const { formatNumber } = useAdminFormat();
  const { progress, error, status } = draft;
  const animated = status?.facts?.kind === "image" && status.facts.frames > 1;
  const label =
    error ??
    (status?.canSend
      ? t("shell.copilot.attachmentReady", {
          mode: animated
            ? t("shell.copilot.firstFrame")
            : t(`shell.copilot.processingMode.${status.processingMode}`),
        })
      : progress === "checking"
        ? t("shell.copilot.checking")
        : progress === "queued"
          ? t("transfer.queued")
          : progress === "scanning"
            ? t("transfer.scanning")
            : progress === "accepted"
              ? t("transfer.confirming")
              : t("transfer.uploading"));
  const uploading = typeof progress === "number" && !error;
  const compact = status?.canSend && !error;
  const pdf = status?.facts?.kind === "pdf" && (
    <PdfReadability facts={status.facts} mode={status.processingMode} />
  );
  // Keep the live announcement in the DOM even when the details popover is closed.
  const details = (
    <>
      {label}
      {pdf}
    </>
  );
  return (
    <>
      {compact && animated && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 rounded-b-lg bg-black/65 py-0.5 text-center text-xs text-white"
        >
          {t("shell.copilot.firstFrameBadge")}
        </span>
      )}
      {compact && (pdf || status.processingMode === "audio") && (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t("shell.copilot.attachmentDetails", { name })}
                className="absolute top-0 left-0 rounded-full text-muted-foreground group-focus-within/draft:opacity-100 group-hover/draft:opacity-100 pointer-fine:opacity-0"
              />
            }
          >
            <HugeiconsIcon aria-hidden="true" icon={InformationCircleIcon} />
          </PopoverTrigger>
          <PopoverContent
            aria-label={t("shell.copilot.attachmentDetails", { name })}
            side="top"
            align="start"
            className="max-h-60 w-64 gap-1 overflow-y-auto p-3 text-xs"
          >
            {details}
          </PopoverContent>
        </Popover>
      )}
      <span
        className={
          compact ? "sr-only" : "mt-1 flex items-center gap-1 text-xs text-muted-foreground"
        }
      >
        <output
          className={cn("wrap-anywhere", error && "text-destructive")}
          aria-live="polite"
          aria-atomic="true"
        >
          <span className="sr-only">{name} </span>
          {details}
        </output>
        {uploading && <span>{formatNumber(progress / 100, { style: "percent" })}</span>}
      </span>
      {uploading && (
        <Progress
          value={progress}
          aria-label={t("transfer.uploadProgress", { fileName: name })}
          className="mt-1 **:data-[slot=progress-track]:h-1"
        />
      )}
    </>
  );
}

type ComposerProps = Omit<ComponentProps<typeof PromptInput>, "onSend"> & {
  agentId: string;
  threadId: string;
  onSend: (text: string, options?: ComposerSendOptions) => Promise<SubmissionResult>;
  onSendAttachments: SendAttachments;
  modelOverride?: AttachmentModelQuery;
  onDictationBusyChange?: (busy: boolean) => void;
};

export function AgentAttachmentComposer({
  agentId,
  threadId,
  onSend,
  onSendAttachments,
  modelOverride,
  onDictationBusyChange,
  ...composer
}: ComposerProps) {
  const t = useTranslations("shell.copilot");
  const transfer = useTranslations("transfer");
  const { formatBytes } = useAdminFormat();
  const sources = useTranslations("files.sources");
  const authz = useAuthz();
  const allowed = useHasPermission(AGENT_ATTACHMENT_READ_PERMISSIONS);
  const canUpload = useHasPermission(AGENT_ATTACHMENT_UPLOAD_PERMISSIONS);
  const target = { agentId, threadId };
  const capabilities = $api.useQuery(
    "get",
    "/api/agents/{agentId}/threads/{threadId}/attachments/capabilities",
    { params: { path: target, query: modelOverride } },
    {
      ...useAttachmentQueryOptions(),
      enabled: allowed,
      refetchOnWindowFocus: false,
      placeholderData: (previousData, previousQuery) => {
        if (
          !previousQuery ||
          hashKey([previousQuery.queryKey, authz]) !== previousQuery.queryHash
        ) {
          return undefined;
        }
        const prevInit = previousQuery.queryKey[2] as
          | { params?: { path?: { agentId?: string; threadId?: string } } }
          | undefined;
        const prevPath = prevInit?.params?.path;
        return prevPath?.agentId === agentId && prevPath?.threadId === threadId
          ? previousData
          : undefined;
      },
    },
  );
  // Keep previous limits only to avoid unmounting the toolbar trigger while
  // refetching for a different model or reasoning effort in the same thread.
  const displayedLimits = allowed && !capabilities.isError ? capabilities.data : undefined;
  const limits = capabilities.isPlaceholderData ? undefined : displayedLimits;
  const queue = useAgentAttachmentQueue(
    { path: target, query: modelOverride },
    onSendAttachments,
    limits,
  );
  const { drafts, rejection, submitting } = queue;
  const access: Pick<FileAccess, "requestPreview"> = {
    requestPreview: (fileId, signal) =>
      apiFetchClient.GET(
        "/api/agents/{agentId}/threads/{threadId}/attachments/candidates/{fileId}/preview-url",
        { params: { path: { ...target, fileId } }, signal },
      ),
  };
  const previews = drafts.map((draft) =>
    draft.error
      ? undefined
      : draft.candidate
        ? storedPreview(draft.candidate, access, draft.key)
        : localPreview(draft.key, draft.file),
  );
  const preview = useFilePreview(previews);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [upload] = useState(createFileInputController);
  const [picker] = useState(() => createDialogController());
  const [localDraft, setLocalDraft] = useState("");
  const [focusTick, setFocusTick] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const draft = composer.value ?? localDraft;
  const setDraft = composer.onValueChange ?? setLocalDraft;
  const [caret, setCaret] = useState(0);
  const [dismissedToken, setDismissedToken] = useState<string | null>(null);
  const [activeSkillIndex, setActiveSkillIndex] = useState(0);
  const [selectedSkill, setSelectedSkill] = useState<AvailableAgentSkill | null>(null);
  const dictation = useVoiceDictation({
    agentId,
    onTranscribed(text) {
      const next = appendDictationText(draft, text);
      setDraft(next);
      setCaret(next.length);
      setFocusTick((tick) => tick + 1);
    },
  });
  useEffect(() => {
    onDictationBusyChange?.(dictation.busy);
    return () => onDictationBusyChange?.(false);
  }, [dictation.busy, onDictationBusyChange]);
  useEffect(() => {
    if (focusTick === 0) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange?.(end, end);
  }, [focusTick]);
  const hintId = useId();
  const skillListboxId = useId();
  const skillOptionPrefix = useId();
  const busy = composer.loading || composer.streaming || submitting;
  const attachmentDisabled = busy || !limits;
  const slashTrigger = !busy ? findSlashSkillTrigger(draft, caret) : null;
  const slashTokenKey = slashTrigger ? `${slashTrigger.start}:${slashTrigger.query}` : null;
  const slashOpen = Boolean(slashTrigger && dismissedToken !== slashTokenKey);
  const skillsQuery = $api.useQuery(
    "get",
    "/api/agents/{agentId}/skills",
    { params: { path: { agentId } } },
    {
      enabled: slashOpen,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  );
  const [pendingPrompt, setPendingPrompt] = useState<{
    prompt: McpPrompt;
    trigger: SlashSkillTrigger;
  } | null>(null);
  const prompts = $api.useQuery(
    "get",
    "/api/agents/{agentId}/prompts",
    { params: { path: { agentId } } },
    { enabled: slashOpen, gcTime: 0 },
  );
  const availableSkills: SlashItem[] = [
    ...(skillsQuery.data ?? []),
    ...(prompts.data?.prompts ?? []).map((prompt) => ({
      name: prompt.slug + "/" + prompt.name,
      description: prompt.description ?? "",
      prompt,
    })),
  ];
  const filteredSkills = slashOpen
    ? filterAvailableSkills(availableSkills, slashTrigger?.query ?? "")
    : [];
  const boundedSkillIndex =
    filteredSkills.length > 0 ? Math.min(activeSkillIndex, filteredSkills.length - 1) : 0;

  function handleDraftChange(next: string) {
    setDraft(next);
    const nextCaret = textareaRef.current?.selectionStart ?? next.length;
    setCaret(nextCaret);
    setActiveSkillIndex(0);
    setDismissedToken(null);
  }

  function selectSkill(skill: SlashItem) {
    if (!slashTrigger) return;
    if ("prompt" in skill) {
      setPendingPrompt({ prompt: skill.prompt, trigger: slashTrigger });
      setDismissedToken(slashTokenKey);
      return;
    }
    const updated = removeSlashTrigger(draft, slashTrigger);
    setSelectedSkill(skill);
    setDraft(updated.text);
    setCaret(updated.caret);
    setDismissedToken(null);
    setActiveSkillIndex(0);
    queueMicrotask(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(updated.caret, updated.caret);
    });
  }

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!slashOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissedToken(slashTokenKey);
      return;
    }
    if (event.key === "ArrowDown" && filteredSkills.length > 0) {
      event.preventDefault();
      setActiveSkillIndex((current) => (current + 1) % filteredSkills.length);
      return;
    }
    if (event.key === "ArrowUp" && filteredSkills.length > 0) {
      event.preventDefault();
      setActiveSkillIndex(
        (current) => (current - 1 + filteredSkills.length) % filteredSkills.length,
      );
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      filteredSkills.length > 0
    ) {
      const chosen = filteredSkills[boundedSkillIndex];
      if (chosen) {
        event.preventDefault();
        selectSkill(chosen);
      }
    }
  }

  async function handleComposerSend(text: string) {
    const skillName = selectedSkill?.name;
    const sendOptions = skillName ? { skillName } : undefined;
    const { accepted, clearSkill } = await (drafts.length
      ? queue.submit(text, sendOptions)
      : sendOptions
        ? onSend(text, sendOptions)
        : onSend(text));
    if (clearSkill) setSelectedSkill(null);
    return accepted;
  }
  const extensions = [...new Set(displayedLimits?.formats.flatMap(({ extensions }) => extensions))];
  const recordingHint = displayedLimits?.formats.some((item) => item.processingMode === "audio")
    ? t("audioLimits", { size: formatBytes(displayedLimits.maxSizeBytes) })
    : t("documentErrors.TRANSCRIPTION_UNAVAILABLE");
  const hint =
    displayedLimits &&
    [
      transfer("attachmentLimits", {
        formats: extensions.join(", "),
        size: formatBytes(displayedLimits.maxSizeBytes),
      }),
      transfer("countLimit", { count: displayedLimits.maxFiles }),
      recordingHint,
    ].join(" · ");

  function remove(key: string) {
    queue.remove(key);
    trigger?.focus();
  }

  return (
    <>
      {pendingPrompt && (
        <PromptDialog
          prompt={pendingPrompt.prompt}
          agentId={agentId}
          onClose={() => setPendingPrompt(null)}
          onInsert={(text) => {
            const { trigger } = pendingPrompt;
            const next = draft.slice(0, trigger.start) + text + draft.slice(trigger.end);
            setDraft(next);
            setCaret(trigger.start + text.length);
            setFocusTick((tick) => tick + 1);
            setPendingPrompt(null);
          }}
        />
      )}
      <PromptInput
        {...composer}
        value={draft}
        onValueChange={handleDraftChange}
        textareaRef={textareaRef}
        onTextareaKeyDown={handleTextareaKeyDown}
        onTextareaSelect={(event) => {
          setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
        }}
        textareaAriaProps={
          slashOpen
            ? {
                role: "combobox",
                "aria-autocomplete": "list",
                "aria-expanded": true,
                "aria-controls": filteredSkills.length > 0 ? skillListboxId : undefined,
                "aria-activedescendant":
                  filteredSkills.length > 0
                    ? `${skillOptionPrefix}-${boundedSkillIndex}`
                    : undefined,
              }
            : undefined
        }
        overlay={
          slashOpen ? (
            <SlashSkillPopover
              listboxId={skillListboxId}
              optionIdPrefix={skillOptionPrefix}
              authNeeded={prompts.data?.authNeeded ?? []}
              promptError={prompts.isError}
              skills={filteredSkills}
              totalCount={availableSkills.length}
              activeIndex={boundedSkillIndex}
              isPending={skillsQuery.isPending}
              isError={skillsQuery.isError}
              onHoverIndex={setActiveSkillIndex}
              onSelect={selectSkill}
              onRetry={() => {
                void skillsQuery.refetch();
                void prompts.refetch();
              }}
            />
          ) : undefined
        }
        submitDisabled={queue.submitDisabled || dictation.busy}
        onSend={handleComposerSend}
        onFiles={limits && canUpload && !busy ? queue.add : undefined}
        actions={
          (displayedLimits || dictation.available) && (
            <div className="flex shrink-0 items-center gap-1">
              {displayedLimits && (
                <>
                  <span className="sr-only" id={hintId}>
                    {hint}
                  </span>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      ref={setTrigger}
                      disabled={attachmentDisabled}
                      render={
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="rounded-full"
                          aria-label={t("addAttachment")}
                          aria-describedby={hintId}
                          title={t("addAttachment")}
                        />
                      }
                    >
                      <HugeiconsIcon
                        aria-hidden="true"
                        className="size-5"
                        icon={PlusSignIcon}
                        strokeWidth={2}
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent side="top" align="start" className="w-max">
                      {canUpload && (
                        <DropdownMenuItem
                          disabled={attachmentDisabled}
                          onSelect={() => upload.open()}
                        >
                          <HugeiconsIcon aria-hidden="true" icon={Upload01Icon} />
                          {t("uploadFiles")}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        disabled={attachmentDisabled}
                        onSelect={() => void picker.open()}
                      >
                        <HugeiconsIcon aria-hidden="true" icon={FolderOpenIcon} />
                        {t("availableFiles")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {/* Both targets must outlive the menu items that launch them. */}
                  {canUpload && (
                    <FileInput
                      controller={upload}
                      className="hidden"
                      multiple
                      accept={extensions.join(",")}
                      value={[]}
                      onValueChange={queue.add}
                      onReject={(items) => queue.reject(items.map(({ file }) => file.name))}
                      disabled={attachmentDisabled}
                      announcement={() => null}
                    />
                  )}
                  <FilePicker
                    permission={AGENT_ATTACHMENT_READ_PERMISSIONS}
                    label={t("availableFiles")}
                    menu={{ controller: picker, trigger }}
                    queryOptions={(query) =>
                      $api.queryOptions(
                        "get",
                        "/api/agents/{agentId}/threads/{threadId}/attachments/candidates",
                        { params: { path: target, query: { ...query, ...modelOverride } } },
                      )
                    }
                    sources={AGENT_CANDIDATE_SOURCES.map((value) => ({
                      value,
                      label: sources(value),
                    }))}
                    access={access}
                    disabled={attachmentDisabled}
                    extensions={extensions}
                    sizeLimit={displayedLimits.maxSizeBytes}
                    maxFiles={displayedLimits.maxFiles}
                    retainedIds={queue.retainedIds}
                    remaining={displayedLimits.maxFiles - drafts.length}
                    onSelect={queue.pick}
                    checkSelection={queue.checkBeforeSelection}
                  />
                </>
              )}
              <VoiceDictationButton dictation={dictation} disabled={busy} />
            </div>
          )
        }
        attachments={
          <>
            {selectedSkill && (
              <SelectedSkillChip
                skill={selectedSkill}
                disabled={busy}
                onRemove={() => {
                  setSelectedSkill(null);
                  textareaRef.current?.focus();
                }}
              />
            )}
            <VoiceDictationStatus dictation={dictation} />
            {allowed && capabilities.isError && (
              <QueryErrorAlert
                className="m-2 grow"
                message={t("attachmentCapabilitiesFailed")}
                onRetry={() => void capabilities.refetch()}
              />
            )}
            {drafts.length > 0 && (
              <div className="w-full min-w-0 px-2 pt-1">
                <ol
                  aria-label={transfer("attachmentFiles")}
                  className="flex min-w-0 items-start gap-3 overflow-x-auto overscroll-x-contain py-2 pr-2 pl-1"
                >
                  {drafts.map((draft, index) => {
                    const { key } = draft;
                    const file = draftFile(draft);
                    const image =
                      allowed && previews[index]?.kind === "image" ? previews[index] : undefined;
                    const name = drafts.some(
                      (other) => other.key !== key && draftFile(other).name === file.name,
                    )
                      ? t("attachmentIndex", { index: index + 1, name: file.name })
                      : file.name;
                    return (
                      <li key={key} className="group/draft relative w-16 shrink-0">
                        <div
                          className={cn(
                            "flex aspect-square flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border bg-background [&>img]:size-full [&>img]:object-cover",
                            draft.error && "border-destructive",
                          )}
                        >
                          {image && draft.file ? (
                            <AttachmentThumbnail image={draft.file} />
                          ) : image && draft.status?.canSend ? (
                            <CandidateThumbnail source={image} />
                          ) : (
                            <>
                              <FileTypeIcon fileName={file.name} size={28} />
                              <span
                                className="w-full truncate px-1.5 text-center text-xs"
                                title={name}
                              >
                                {file.name}
                              </span>
                            </>
                          )}
                        </div>
                        {preview.canPreview(key) && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="absolute inset-x-0 top-0 aspect-square h-auto w-full hover:bg-foreground/5"
                            aria-label={transfer("previewFile", { fileName: name })}
                            title={name + " · " + formatBytes(file.size)}
                            onClick={() => preview.open(key)}
                          />
                        )}
                        <DraftStatus draft={draft} name={name} />
                        {draft.retryable && (
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="outline"
                            className="absolute -top-1.5 -left-1 rounded-full shadow-sm"
                            disabled={busy || !limits}
                            aria-label={
                              draft.candidate || draft.progress === "checking"
                                ? t("retryCheck", { name })
                                : transfer(
                                    draft.confirmationId ? "retryConfirmation" : "retryFile",
                                    { fileName: name },
                                  )
                            }
                            onClick={() => {
                              queue.retry(draft);
                              trigger?.focus();
                            }}
                          >
                            <HugeiconsIcon aria-hidden="true" icon={RefreshIcon} />
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="outline"
                          className="absolute -top-1.5 -right-1.5 rounded-full shadow-sm"
                          disabled={submitting}
                          aria-label={transfer("removeFile", { fileName: name })}
                          onClick={() => remove(key)}
                        >
                          <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} />
                        </Button>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}
            {rejection && (
              <p className="w-full px-3 pt-2 text-xs wrap-anywhere text-destructive" role="alert">
                {rejection}
              </p>
            )}
          </>
        }
      />
      {preview.dialog}
    </>
  );
}
