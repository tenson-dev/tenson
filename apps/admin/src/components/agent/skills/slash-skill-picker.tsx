import { AiSparklesIcon, Cancel01Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import type { AgentSkillRef } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { FieldLabel } from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { cn } from "@tenson/ui/lib/utils";
import { useState, useId } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { FormDialog } from "../../form/form-dialog";

type Catalog = ApiComponents["schemas"]["McpPromptCatalog"];
export type McpPrompt = Catalog["prompts"][number];
export type SlashItem =
  | AvailableAgentSkill
  | { name: string; description: string; prompt: McpPrompt };

export interface AvailableAgentSkill {
  name: AgentSkillRef;
  description: string;
}

export interface SlashSkillTrigger {
  start: number;
  end: number;
  query: string;
}

const SLASH_TRIGGER_RE = /(?:^|\s)\/([^\s/]*)$/;

/**
 * Detects an active `/` skill trigger right before the caret when `/` appears at the
 * start of input or after whitespace (avoiding URLs or paths like `https://...` or `a/b`).
 */
export function findSlashSkillTrigger(text: string, caret: number): SlashSkillTrigger | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const beforeCaret = text.slice(0, safeCaret);
  const match = SLASH_TRIGGER_RE.exec(beforeCaret);
  if (!match) return null;
  const query = match[1] ?? "";
  const slashIndex = safeCaret - query.length - 1;
  if (slashIndex < 0 || text[slashIndex] !== "/") return null;
  return { start: slashIndex, end: safeCaret, query };
}

/**
 * Removes the `/query` trigger token from the draft and returns the updated text + cursor offset.
 */
export function removeSlashTrigger(
  text: string,
  trigger: SlashSkillTrigger,
): { text: string; caret: number } {
  const before = text.slice(0, trigger.start);
  const after = text.slice(trigger.end);
  if (before.endsWith(" ") && after.startsWith(" ")) {
    return { text: before + after.slice(1), caret: before.length };
  }
  if (!before && after.startsWith(" ")) {
    return { text: after.slice(1), caret: 0 };
  }
  return { text: before + after, caret: before.length };
}

export function filterAvailableSkills<T extends SlashItem>(
  skills: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...skills];
  return skills.filter(
    (skill) =>
      skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle),
  );
}

export function SlashSkillPopover({
  authNeeded,
  promptError,
  listboxId,
  optionIdPrefix,
  skills,
  totalCount,
  activeIndex,
  isPending,
  isError,
  onHoverIndex,
  onSelect,
  onRetry,
}: {
  authNeeded: Catalog["authNeeded"];
  promptError: boolean;
  listboxId: string;
  optionIdPrefix: string;
  skills: readonly SlashItem[];
  totalCount: number;
  activeIndex: number;
  isPending: boolean;
  isError: boolean;
  onHoverIndex: (index: number) => void;
  onSelect: (skill: SlashItem) => void;
  onRetry: () => void;
}) {
  const t = useTranslations("shell.copilot.skills");
  const mcp = useTranslations("agent.mcp");
  const shell = useTranslations("shell");

  return (
    <div className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-md">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2 text-xs">
        <span className="flex items-center gap-1.5 font-medium text-foreground">
          <HugeiconsIcon
            aria-hidden="true"
            className="size-3.5 text-primary"
            icon={AiSparklesIcon}
            strokeWidth={2}
          />
          {t("pickerLabel")}
        </span>
        <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
          {t("pickerHint")}
        </span>
      </div>
      {authNeeded.map(({ slug, name }) => (
        <a
          className="block px-3 py-2 text-xs font-medium text-primary underline"
          key={slug}
          href="/account?tab=mcp"
        >
          {mcp("authorizeName", { name })}
        </a>
      ))}
      {promptError && (
        <Button type="button" size="xs" variant="ghost" onClick={onRetry}>
          {mcp("promptError")} · {shell("retry")}
        </Button>
      )}
      {isPending ? (
        <output className="block px-3 py-4 text-center text-xs text-muted-foreground">
          {t("loading")}
        </output>
      ) : isError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 px-3 py-3 text-xs text-destructive"
        >
          <span>{t("loadFailed")}</span>
          <Button type="button" size="xs" variant="outline" onClick={onRetry}>
            <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={RefreshIcon} />
            {shell("retry")}
          </Button>
        </div>
      ) : skills.length === 0 ? (
        <output className="block px-3 py-4 text-center text-xs text-muted-foreground">
          {totalCount === 0 ? t("empty") : t("noMatches")}
        </output>
      ) : (
        <ScrollArea className="max-h-60">
          <div
            id={listboxId}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- WAI-ARIA slash command popup requires custom listbox/option semantics for rich multi-line items.
            role="listbox"
            aria-label={t("pickerLabel")}
            className="flex flex-col gap-0.5 p-1.5"
          >
            {skills.map((skill, index) => {
              const selected = index === activeIndex;
              return (
                <button
                  key={"prompt" in skill ? "mcp:" + skill.name : skill.name}
                  id={`${optionIdPrefix}-${index}`}
                  type="button"
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Rich multi-line skill items cannot render inside native <option>.
                  role="option"
                  aria-selected={selected}
                  className={cn(
                    "flex w-full flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors outline-none",
                    selected
                      ? "bg-accent text-accent-foreground"
                      : "text-foreground hover:bg-accent/60",
                  )}
                  onMouseEnter={() => onHoverIndex(index)}
                  onMouseDown={(event) => {
                    // Keep focus inside the composer textarea so blur does not flicker the popover.
                    event.preventDefault();
                  }}
                  onClick={() => onSelect(skill)}
                >
                  <span className="font-mono text-xs font-medium">
                    /{skill.name}{" "}
                    {"prompt" in skill && (
                      <span className="text-primary">MCP · {mcp("promptsTab")}</span>
                    )}
                  </span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {skill.description}
                  </span>
                </button>
              );
            })}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}

export function SelectedSkillChip({
  skill,
  disabled,
  onRemove,
}: {
  skill: AvailableAgentSkill;
  disabled?: boolean;
  onRemove: () => void;
}) {
  const t = useTranslations("shell.copilot.skills");
  return (
    <section aria-label={t("selectedLabel")} className="flex w-full items-center px-3 pt-2">
      <div
        title={skill.description}
        className="flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-primary/25 bg-primary/8 py-0.5 ps-2.5 pe-1 text-xs text-foreground"
      >
        <HugeiconsIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-primary"
          icon={AiSparklesIcon}
          strokeWidth={2}
        />
        <span className="shrink-0 font-mono font-medium text-primary">/{skill.name}</span>
        {skill.description ? (
          <span className="min-w-0 truncate text-muted-foreground">{skill.description}</span>
        ) : null}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="size-5 shrink-0 rounded-full"
          disabled={disabled}
          aria-label={t("remove", { name: skill.name })}
          onClick={onRemove}
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-3"
            icon={Cancel01Icon}
            strokeWidth={2}
          />
        </Button>
      </div>
    </section>
  );
}

export function PromptDialog({
  agentId,
  prompt,
  onInsert,
  onClose,
}: {
  agentId: string;
  prompt: McpPrompt;
  onInsert: (text: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("agent.mcp");
  const action = useApiAction();
  const prefix = useId();
  const [args, setArgs] = useState<Record<string, string>>({});
  return (
    <FormDialog
      open
      title={prompt.name}
      description={prompt.description ?? prompt.slug}
      submitLabel={t("insertPrompt")}
      pending={action.pending}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      submitDisabled={prompt.arguments?.some(
        (arg) => arg.required && (!Object.hasOwn(args, arg.name) || !args[arg.name]?.trim()),
      )}
      onSubmit={async () => {
        await action.run(
          (api) =>
            api.POST("/api/agents/{agentId}/prompts/resolve", {
              params: { path: { agentId } },
              body: { slug: prompt.slug, name: prompt.name, arguments: args },
            }),
          {
            fallbackError: t("promptError"),
            onSuccess: (data) => {
              if (data) onInsert(data.text);
            },
          },
        );
      }}
    >
      {prompt.arguments?.map((arg, index) => (
        <div className="space-y-2" key={arg.name}>
          <FieldLabel required={arg.required} htmlFor={prefix + index}>
            {arg.name}
          </FieldLabel>
          <Input
            id={prefix + index}
            value={Object.hasOwn(args, arg.name) ? args[arg.name] : ""}
            onChange={(event) => setArgs({ ...args, [arg.name]: event.currentTarget.value })}
          />
          {arg.description && <p className="text-xs text-muted-foreground">{arg.description}</p>}
        </div>
      ))}
    </FormDialog>
  );
}
