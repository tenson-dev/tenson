import { AiSparklesIcon, Cancel01Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { AgentSkillRef } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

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

export function filterAvailableSkills(
  skills: readonly AvailableAgentSkill[],
  query: string,
): AvailableAgentSkill[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...skills];
  return skills.filter(
    (skill) =>
      skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle),
  );
}

export function SlashSkillPopover({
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
  listboxId: string;
  optionIdPrefix: string;
  skills: readonly AvailableAgentSkill[];
  totalCount: number;
  activeIndex: number;
  isPending: boolean;
  isError: boolean;
  onHoverIndex: (index: number) => void;
  onSelect: (skill: AvailableAgentSkill) => void;
  onRetry: () => void;
}) {
  const t = useTranslations("shell.copilot.skills");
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
                  key={skill.name}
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
                  <span className="font-mono text-xs font-medium">/{skill.name}</span>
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
