"use client";

import {
  TextAlignCenterIcon,
  TextAlignJustifyIcon,
  TextAlignLeftIcon,
  TextAlignRightIcon,
  TextBoldIcon,
  ArrowDown01Icon,
  CodeIcon,
  Eraser01Icon,
  ExternalLinkIcon,
  CodeSquareIcon,
  TextItalicIcon,
  Link02Icon,
  LeftToRightListBulletIcon,
  ListChecksIcon,
  LeftToRightListNumberIcon,
  MinusSignIcon,
  LeftToRightBlockQuoteIcon,
  RedoIcon,
  TextStrikethroughIcon,
  Table02Icon,
  TextUnderlineIcon,
  UndoIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ChainedCommands, Editor } from "@tiptap/core";
import type { SelectionBookmark, Transaction } from "@tiptap/pm/state";
import { useTiptapState } from "@tiptap/react";
import { Toolbar, ToolbarButton, ToolbarGroup } from "@ui-sdk/react/toolbar";
import { TooltipShortcut } from "@ui-sdk/react/tooltip";
import { normalizeSafeRichTextUrl } from "@workspace/shared";
import { cn } from "cn";
import type {
  ComponentPropsWithoutRef,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Button, buttonVariants } from "../../components/button";
import {
  DropdownMenu as Menu,
  DropdownMenuContent as MenuContent,
  DropdownMenuItem as MenuItem,
  DropdownMenuTrigger as MenuTrigger,
} from "../../components/dropdown-menu";
import { Input } from "../../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/popover";
import { Toggle } from "../../components/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/tooltip";
import { EditorMediaButton } from "./media-button";
import type { EditorMessage } from "./messages";
import { editorMessages } from "./messages";
import { useEditorSettings, useRichTextEditor } from "./root";

export type EditorCommand = (chain: ChainedCommands) => ChainedCommands;

interface Action {
  active?: (editor: Editor) => boolean;
  command: EditorCommand;
  icon: ComponentPropsWithoutRef<typeof HugeiconsIcon>["icon"];
  label: EditorMessage;
  shortcut?: string;
}

export const markActions: readonly Action[] = [
  {
    label: "bold",
    icon: TextBoldIcon,
    shortcut: "mod+b",
    command: (chain) => chain.toggleBold(),
    active: (editor) => editor.isActive("bold"),
  },
  {
    label: "italic",
    icon: TextItalicIcon,
    shortcut: "mod+i",
    command: (chain) => chain.toggleItalic(),
    active: (editor) => editor.isActive("italic"),
  },
  {
    label: "underline",
    icon: TextUnderlineIcon,
    shortcut: "mod+u",
    command: (chain) => chain.toggleUnderline(),
    active: (editor) => editor.isActive("underline"),
  },
  {
    label: "strike",
    icon: TextStrikethroughIcon,
    shortcut: "mod+shift+s",
    command: (chain) => chain.toggleStrike(),
    active: (editor) => editor.isActive("strike"),
  },
  {
    label: "inlineCode",
    icon: CodeIcon,
    shortcut: "mod+e",
    command: (chain) => chain.toggleCode(),
    active: (editor) => editor.isActive("code"),
  },
];

const historyActions: readonly Action[] = [
  {
    label: "undo",
    icon: UndoIcon,
    shortcut: "mod+z",
    command: (chain) => chain.undo(),
  },
  {
    label: "redo",
    icon: RedoIcon,
    shortcut: "mod+shift+z",
    command: (chain) => chain.redo(),
  },
];

const blockActions: readonly Action[] = [
  {
    label: "bulletList",
    icon: LeftToRightListBulletIcon,
    shortcut: "mod+shift+8",
    command: (chain) => chain.toggleBulletList(),
    active: (editor) => editor.isActive("bulletList"),
  },
  {
    label: "orderedList",
    icon: LeftToRightListNumberIcon,
    shortcut: "mod+shift+7",
    command: (chain) => chain.toggleOrderedList(),
    active: (editor) => editor.isActive("orderedList"),
  },
  {
    label: "taskList",
    icon: ListChecksIcon,
    shortcut: "mod+shift+9",
    command: (chain) => chain.toggleTaskList(),
    active: (editor) => editor.isActive("taskList"),
  },
  {
    label: "blockquote",
    icon: LeftToRightBlockQuoteIcon,
    shortcut: "mod+shift+b",
    command: (chain) => chain.toggleBlockquote(),
    active: (editor) => editor.isActive("blockquote"),
  },
  {
    label: "codeBlock",
    icon: CodeSquareIcon,
    shortcut: "mod+alt+c",
    command: (chain) => chain.toggleCodeBlock(),
    active: (editor) => editor.isActive("codeBlock"),
  },
  {
    label: "divider",
    icon: MinusSignIcon,
    command: (chain) => chain.setHorizontalRule(),
  },
];

const alignActions: readonly Action[] = [
  {
    label: "alignLeft",
    icon: TextAlignLeftIcon,
    shortcut: "mod+shift+l",
    command: (chain) => chain.setTextAlign("left"),
    active: (editor) => editor.isActive({ textAlign: "left" }),
  },
  {
    label: "alignCenter",
    icon: TextAlignCenterIcon,
    shortcut: "mod+shift+e",
    command: (chain) => chain.setTextAlign("center"),
    active: (editor) => editor.isActive({ textAlign: "center" }),
  },
  {
    label: "alignRight",
    icon: TextAlignRightIcon,
    shortcut: "mod+shift+r",
    command: (chain) => chain.setTextAlign("right"),
    active: (editor) => editor.isActive({ textAlign: "right" }),
  },
  {
    label: "alignJustify",
    icon: TextAlignJustifyIcon,
    shortcut: "mod+shift+j",
    command: (chain) => chain.setTextAlign("justify"),
    active: (editor) => editor.isActive({ textAlign: "justify" }),
  },
];

const clearFormatting: Action = {
  label: "clearFormatting",
  icon: Eraser01Icon,
  command: (chain) => chain.unsetAllMarks().clearNodes(),
};

export const insertTable: EditorCommand = (chain) =>
  chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true });

const tableActions: readonly {
  label: EditorMessage;
  command: EditorCommand;
}[] = [
  { label: "insertTable", command: insertTable },
  { label: "rowBefore", command: (chain) => chain.addRowBefore() },
  { label: "rowAfter", command: (chain) => chain.addRowAfter() },
  { label: "columnBefore", command: (chain) => chain.addColumnBefore() },
  { label: "columnAfter", command: (chain) => chain.addColumnAfter() },
  { label: "deleteRow", command: (chain) => chain.deleteRow() },
  { label: "deleteColumn", command: (chain) => chain.deleteColumn() },
  { label: "mergeCells", command: (chain) => chain.mergeCells() },
  { label: "splitCell", command: (chain) => chain.splitCell() },
  { label: "headerRow", command: (chain) => chain.toggleHeaderRow() },
  { label: "headerColumn", command: (chain) => chain.toggleHeaderColumn() },
  { label: "deleteTable", command: (chain) => chain.deleteTable() },
];

const headingLevels = [1, 2, 3] as const;
const DEFAULT_HEADING_STATES = headingLevels.map(() => true);
const DEFAULT_TABLE_STATES = tableActions.map(() => false);
const iconButtonClass = buttonVariants({ size: "icon-sm", variant: "ghost" });
const activeButtonClass =
  "bg-primary text-primary-foreground not-data-disabled:not-disabled:hover:bg-primary/80 data-open:not-data-disabled:not-disabled:bg-primary/80";

const LINK_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+\-.]*:/u;
const LINK_DOMAIN_RE = /^[^\s/]+\.[^\s/]+/u;

const normalizeLinkHref = (raw: string) => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const candidate =
    !LINK_SCHEME_RE.test(trimmed) && LINK_DOMAIN_RE.test(trimmed) ? `https://${trimmed}` : trimmed;
  return normalizeSafeRichTextUrl(candidate);
};

export const EditorActionButton = ({ action }: { action: Action }) => {
  const { locale } = useEditorSettings();
  const { editor } = useRichTextEditor();
  const state = useTiptapState(({ editor: instance }) => ({
    active: action.active?.(instance),
    enabled: instance.isEditable && action.command(instance.can().chain()).run(),
  }));
  const label = editorMessages[locale][action.label];
  const Icon = action.icon;
  const actionProps = {
    "aria-label": label,
    className: iconButtonClass,
    disabled: !state.enabled,
    onMouseDown: (event: ReactMouseEvent<HTMLButtonElement>) => event.preventDefault(),
    type: "button" as const,
  };
  const run = () => action.command(editor.chain().focus()).run();
  const control = action.active ? (
    <Toggle {...actionProps} onPressedChange={run} pressed={state.active ?? false} size="sm" />
  ) : (
    <ToolbarButton {...actionProps} onClick={run} />
  );

  return (
    <Tooltip shortcut={action.shortcut}>
      <TooltipTrigger render={control}>
        <HugeiconsIcon aria-hidden className="size-4" icon={Icon} strokeWidth={2} />
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {action.shortcut && <TooltipShortcut className="rounded bg-background/15 px-1 text-xs" />}
      </TooltipContent>
    </Tooltip>
  );
};

const HeadingMenu = () => {
  const { locale } = useEditorSettings();
  const messages = editorMessages[locale];
  const { editor } = useRichTextEditor();
  const [open, setOpen] = useState(false);
  const { headings, level, paragraph } = useTiptapState(({ editor: instance }) => ({
    headings: open
      ? headingLevels.map((candidate) => instance.can().setHeading({ level: candidate }))
      : DEFAULT_HEADING_STATES,
    level: headingLevels.find((candidate) => instance.isActive("heading", { level: candidate })),
    paragraph: open ? instance.can().setParagraph() : true,
  }));
  const chooseStyle = (value: string) => {
    const selected = headingLevels.find((candidate) => String(candidate) === value);
    const chain = editor.chain().focus();
    if (selected) {
      chain.setHeading({ level: selected }).run();
    } else {
      chain.setParagraph().run();
    }
  };

  return (
    <Menu onAction={chooseStyle} onOpenChange={setOpen}>
      <ToolbarButton
        aria-label={messages.paragraphStyle}
        className={buttonVariants({ size: "sm", variant: "ghost" })}
        render={<MenuTrigger />}
      >
        {level ? `${messages.heading} ${level}` : messages.paragraph}
        <HugeiconsIcon aria-hidden className="size-3" icon={ArrowDown01Icon} strokeWidth={2} />
      </ToolbarButton>
      <MenuContent align="start">
        <MenuItem disabled={!paragraph} value="paragraph">
          {messages.paragraph}
        </MenuItem>
        {headingLevels.map((candidate, index) => (
          <MenuItem disabled={!headings[index]} key={candidate} value={String(candidate)}>
            {messages.heading} {candidate}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
};

const TableMenu = () => {
  const { locale } = useEditorSettings();
  const messages = editorMessages[locale];
  const { editor } = useRichTextEditor();
  const [open, setOpen] = useState(false);
  const enabled = useTiptapState(({ editor: instance }) => {
    if (!open) {
      return DEFAULT_TABLE_STATES;
    }
    return tableActions.map(({ label, command }) => {
      if (label === "insertTable" && instance.isActive("table")) {
        return false;
      }
      return command(instance.can().chain()).run();
    });
  });

  return (
    <Menu
      onAction={(value) => {
        const action = tableActions.find(({ label }) => label === value);
        action?.command(editor.chain().focus()).run();
      }}
      onOpenChange={setOpen}
    >
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <ToolbarButton
              aria-label={messages.table}
              className={iconButtonClass}
              render={<MenuTrigger />}
            />
          }
        >
          <HugeiconsIcon aria-hidden className="size-4" icon={Table02Icon} strokeWidth={2} />
        </TooltipTrigger>
        <TooltipContent>{messages.table}</TooltipContent>
      </Tooltip>
      <MenuContent align="start" className="max-h-72 overflow-y-auto">
        {tableActions.map(({ label }, index) => (
          <MenuItem disabled={!enabled[index]} key={label} value={label}>
            {messages[label]}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
};

export const EditorLinkButton = ({ shortcut = false }: { shortcut?: boolean }) => {
  const { locale, registerLinkOpener } = useEditorSettings();
  const messages = editorMessages[locale];
  const { editor } = useRichTextEditor();
  const { active, enabled } = useTiptapState(({ editor: instance }) => {
    const isLink = instance.isActive("link");
    return {
      active: isLink,
      enabled:
        instance.isEditable && (isLink || instance.can().setLink({ href: "https://example.com" })),
    };
  });
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState("");
  const [linkText, setLinkText] = useState("");
  const [needsText, setNeedsText] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const selection = useRef<SelectionBookmark | null>(null);
  const fieldId = useId();
  const textFieldId = useId();

  const openPopover = useCallback(() => {
    if (!editor.isEditable) {
      return;
    }
    const isLink = editor.isActive("link");
    if (!(isLink || editor.can().setLink({ href: "https://example.com" }))) {
      return;
    }
    selection.current = editor.state.selection.getBookmark();
    const current: unknown = editor.getAttributes("link").href;
    setHref(typeof current === "string" ? current : "");
    setLinkText("");
    setNeedsText(!isLink && editor.state.selection.empty);
    setInvalid(false);
    setOpen(true);
  }, [editor]);

  useEffect(() => {
    if (!shortcut) {
      return;
    }
    return registerLinkOpener(openPopover);
  }, [openPopover, registerLinkOpener, shortcut]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const mapSelection = ({ transaction }: { transaction: Transaction }) => {
      selection.current = selection.current?.map(transaction.mapping) ?? null;
    };
    editor.on("transaction", mapSelection);
    return () => {
      editor.off("transaction", mapSelection);
    };
  }, [editor, open]);

  const selectedLink = () =>
    editor
      .chain()
      .command(({ tr }) => {
        // The address field owns focus while the original text remains the target.
        if (selection.current) {
          tr.setSelection(selection.current.resolve(tr.doc));
        }
        return true;
      })
      .extendMarkRange("link");

  const applyLink = () => {
    const address = normalizeLinkHref(href);
    if (!address) {
      setInvalid(true);
      return;
    }
    const canApply = editor
      .can()
      .chain()
      .command(({ tr }) => {
        if (selection.current) {
          tr.setSelection(selection.current.resolve(tr.doc));
        }
        return true;
      })
      .setLink({ href: address })
      .run();
    if (!canApply) {
      setInvalid(true);
      return;
    }
    if (needsText) {
      const displayText = linkText.trim() || address;
      const inserted = editor
        .chain()
        .command(({ state, tr }) => {
          if (selection.current) {
            tr.setSelection(selection.current.resolve(tr.doc));
          }
          const linkMark = state.schema.marks.link;
          if (!linkMark) {
            return false;
          }
          const { from, to } = tr.selection;
          const textNode = state.schema.text(displayText, [linkMark.create({ href: address })]);
          tr.replaceWith(from, to, textNode);
          return true;
        })
        .focus()
        .run();
      if (!inserted) {
        setInvalid(true);
        return;
      }
      setOpen(false);
      return;
    }
    if (!selectedLink().setLink({ href: address }).focus().run()) {
      setInvalid(true);
      return;
    }
    setOpen(false);
  };

  const openableHref = active ? normalizeLinkHref(href) : null;

  const handleFieldKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      applyLink();
    }
  };

  return (
    <Popover
      onOpenChange={(next) => {
        if (next) {
          openPopover();
          return;
        }
        setOpen(false);
      }}
      open={open}
    >
      <Tooltip disabled={open} shortcut="mod+k">
        <TooltipTrigger
          render={
            <ToolbarButton
              aria-label={messages.link}
              aria-pressed={active}
              className={cn(iconButtonClass, active && activeButtonClass)}
              disabled={!enabled}
              onMouseDown={(event) => event.preventDefault()}
              render={<PopoverTrigger />}
            />
          }
        >
          <HugeiconsIcon aria-hidden className="size-4" icon={Link02Icon} strokeWidth={2} />
        </TooltipTrigger>
        <TooltipContent>
          {messages.link}
          <TooltipShortcut className="rounded bg-background/15 px-1 text-xs" />
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        aria-label={messages.link}
        className="grid max-w-[calc(100dvw-2rem)] gap-3"
        initialFocus="input"
      >
        <label className="text-sm font-medium" htmlFor={fieldId}>
          {messages.linkAddress}
        </label>
        <Input
          aria-invalid={invalid || undefined}
          id={fieldId}
          inputMode="url"
          onChange={(event) => {
            setHref(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={handleFieldKeyDown}
          placeholder="https://example.com"
          value={href}
        />
        {needsText && (
          <>
            <label className="text-sm font-medium" htmlFor={textFieldId}>
              {messages.linkText}
            </label>
            <Input
              id={textFieldId}
              onChange={(event) => setLinkText(event.target.value)}
              onKeyDown={handleFieldKeyDown}
              placeholder={messages.linkText}
              value={linkText}
            />
          </>
        )}
        {invalid && (
          <p className="text-xs text-destructive" role="alert">
            {messages.invalidLink}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          {openableHref && (
            <a
              aria-label={messages.openLink}
              className="mr-auto inline-flex items-center gap-1 rounded-md text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              href={openableHref}
              rel="noopener noreferrer"
              target="_blank"
            >
              <HugeiconsIcon
                aria-hidden
                className="size-3.5"
                icon={ExternalLinkIcon}
                strokeWidth={2}
              />
              {messages.openLink}
            </a>
          )}
          {active && (
            <Button
              onClick={() => {
                selectedLink().unsetLink().focus().run();
                setOpen(false);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              {messages.removeLink}
            </Button>
          )}
          <Button onClick={applyLink} size="sm" type="button">
            {messages.applyLink}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

export interface RichTextEditorToolbarProps extends ComponentPropsWithoutRef<typeof Toolbar> {
  /** Pins the toolbar to the top of its scroll container (`sticky top-0`). */
  sticky?: boolean;
}

export const RichTextEditorToolbar = ({
  className,
  sticky = false,
  ...props
}: RichTextEditorToolbarProps) => {
  const { locale } = useEditorSettings();
  const messages = editorMessages[locale];
  const editable = useTiptapState(({ editor }) => editor.isEditable);
  if (!editable) {
    return null;
  }

  return (
    <Toolbar
      aria-label={messages.formatting}
      className={cn(
        "flex w-full flex-wrap items-center gap-1 rounded-t-xl border-b bg-muted/40 p-1.5",
        sticky && "sticky top-0 z-10",
        className,
      )}
      {...props}
    >
      <ToolbarGroup className="flex items-center gap-0.5">
        {historyActions.map((action) => (
          <EditorActionButton action={action} key={action.label} />
        ))}
      </ToolbarGroup>
      <HeadingMenu />
      <ToolbarGroup className="flex items-center gap-0.5">
        {markActions.map((action) => (
          <EditorActionButton action={action} key={action.label} />
        ))}
        <EditorLinkButton shortcut />
      </ToolbarGroup>
      <ToolbarGroup className="flex flex-wrap items-center gap-0.5">
        {blockActions.map((action) => (
          <EditorActionButton action={action} key={action.label} />
        ))}
      </ToolbarGroup>
      <ToolbarGroup className="flex items-center gap-0.5">
        {alignActions.map((action) => (
          <EditorActionButton action={action} key={action.label} />
        ))}
      </ToolbarGroup>
      <ToolbarGroup className="flex items-center gap-0.5">
        <TableMenu />
        <EditorMediaButton kind="image" />
        <EditorMediaButton kind="video" />
        <EditorActionButton action={clearFormatting} />
      </ToolbarGroup>
    </Toolbar>
  );
};
