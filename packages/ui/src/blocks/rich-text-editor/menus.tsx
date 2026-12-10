"use client";

import {
  CodeSquareIcon,
  Drag01Icon,
  Heading01Icon,
  Heading02Icon,
  Heading03Icon,
  ImageAdd01Icon,
  LeftToRightListBulletIcon,
  ListChecksIcon,
  LeftToRightListNumberIcon,
  MinusSignIcon,
  PilcrowIcon,
  LeftToRightBlockQuoteIcon,
  Table02Icon,
  Video01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Editor } from "@tiptap/core";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import type { EditorState } from "@tiptap/pm/state";
import { PluginKey, TextSelection } from "@tiptap/pm/state";
import { ReactRenderer, useTiptapState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import type { SuggestionProps } from "@tiptap/suggestion";
import { exitSuggestion, Suggestion } from "@tiptap/suggestion";
import { Listbox, ListboxItem } from "@ui-sdk/react/listbox";
import { Toolbar } from "@ui-sdk/react/toolbar";
import { cn } from "cn";
import type { ComponentPropsWithoutRef, Ref } from "react";
import { useEffect, useId, useImperativeHandle, useRef, useState } from "react";

import { Button } from "../../components/button";
import type { EditorMessage, RichTextEditorLabels } from "./messages";
import { editorLocales, editorMessages } from "./messages";
import { useEditorSettings, useRichTextEditor } from "./root";
import type { EditorCommand } from "./toolbar";
import { EditorActionButton, EditorLinkButton, insertTable, markActions } from "./toolbar";

interface SlashAction {
  command: EditorCommand;
  icon: ComponentPropsWithoutRef<typeof HugeiconsIcon>["icon"];
  id: string;
  keywords: string;
  label: EditorMessage;
  level?: 1 | 2 | 3;
}

interface SlashMedia {
  icon: ComponentPropsWithoutRef<typeof HugeiconsIcon>["icon"];
  id: "image" | "video";
  keywords: string;
  label: "image" | "video";
  level?: never;
}

type SlashItem = SlashAction | SlashMedia;

const slashItems: readonly SlashItem[] = [
  {
    id: "paragraph",
    label: "paragraph",
    keywords: "text p zhengwen",
    icon: PilcrowIcon,
    command: (chain) => chain.setParagraph(),
  },
  {
    id: "h1",
    label: "heading",
    level: 1,
    keywords: "heading h1 biaoti",
    icon: Heading01Icon,
    command: (chain) => chain.setHeading({ level: 1 }),
  },
  {
    id: "h2",
    label: "heading",
    level: 2,
    keywords: "heading h2 biaoti",
    icon: Heading02Icon,
    command: (chain) => chain.setHeading({ level: 2 }),
  },
  {
    id: "h3",
    label: "heading",
    level: 3,
    keywords: "heading h3 biaoti",
    icon: Heading03Icon,
    command: (chain) => chain.setHeading({ level: 3 }),
  },
  {
    id: "bulletList",
    label: "bulletList",
    keywords: "bullet list wuxu",
    icon: LeftToRightListBulletIcon,
    command: (chain) => chain.toggleBulletList(),
  },
  {
    id: "orderedList",
    label: "orderedList",
    keywords: "numbered list youxu",
    icon: LeftToRightListNumberIcon,
    command: (chain) => chain.toggleOrderedList(),
  },
  {
    id: "taskList",
    label: "taskList",
    keywords: "todo task renwu",
    icon: ListChecksIcon,
    command: (chain) => chain.toggleTaskList(),
  },
  {
    id: "blockquote",
    label: "blockquote",
    keywords: "quote yinyong",
    icon: LeftToRightBlockQuoteIcon,
    command: (chain) => chain.toggleBlockquote(),
  },
  {
    id: "codeBlock",
    label: "codeBlock",
    keywords: "code daima",
    icon: CodeSquareIcon,
    command: (chain) => chain.setCodeBlock(),
  },
  {
    id: "divider",
    label: "divider",
    keywords: "horizontal rule fenge",
    icon: MinusSignIcon,
    command: (chain) => chain.setHorizontalRule(),
  },
  {
    id: "table",
    label: "insertTable",
    keywords: "table biaoge",
    icon: Table02Icon,
    command: insertTable,
  },
  {
    id: "image",
    label: "image",
    keywords: "image picture tupian",
    icon: ImageAdd01Icon,
  },
  {
    id: "video",
    label: "video",
    keywords: "video movie shipin",
    icon: Video01Icon,
  },
];

const slashLabel = (item: SlashItem, messages: RichTextEditorLabels) => {
  const label = messages[item.label];
  return item.level ? `${label} ${item.level}` : label;
};

const slashSearchTerms = new Map<string, readonly string[]>(
  slashItems.map((item) => [
    item.id,
    [
      item.keywords.toLowerCase(),
      ...editorLocales.map((language) => slashLabel(item, editorMessages[language]).toLowerCase()),
    ],
  ]),
);

const BUBBLE_MENU_OPTIONS = {
  placement: "top" as const,
  offset: 8,
  flip: true,
  shift: true,
};

const shouldShowBubbleMenu = ({
  editor: instance,
  state,
}: {
  editor: Editor;
  state: EditorState;
}) =>
  instance.isEditable &&
  state.selection instanceof TextSelection &&
  !state.selection.empty &&
  !instance.isActive("codeBlock");

interface SlashListHandle {
  onKeyDown: (event: KeyboardEvent) => boolean;
}

interface SlashListProps extends SuggestionProps<SlashItem, SlashItem> {
  messages: RichTextEditorLabels;
  ref?: Ref<SlashListHandle>;
}

const SlashList = ({ command, editor, items, messages, query, ref }: SlashListProps) => {
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState({ index: 0, query });
  const index = active.query === query ? Math.min(active.index, items.length - 1) : 0;
  const current = items[index];

  useImperativeHandle(
    ref,
    () => ({
      onKeyDown(event) {
        if (!current) {
          return false;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActive({
            index: (index + step + items.length) % items.length,
            query,
          });
          return true;
        }
        if (event.key === "Home") {
          setActive({ index: 0, query });
          return true;
        }
        if (event.key === "End") {
          setActive({ index: items.length - 1, query });
          return true;
        }
        if (event.key === "Enter") {
          command(current);
          return true;
        }
        return false;
      },
    }),
    [command, current, index, items.length, query],
  );

  useEffect(() => {
    const { dom } = editor.view;
    dom.setAttribute("aria-autocomplete", "list");
    if (current) {
      dom.setAttribute("aria-controls", listId);
      dom.setAttribute("aria-expanded", "true");
      dom.setAttribute("aria-activedescendant", `${listId}-${current.id}`);
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    } else {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-expanded");
      dom.removeAttribute("aria-activedescendant");
    }
    return () => {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-expanded");
      dom.removeAttribute("aria-autocomplete");
      dom.removeAttribute("aria-activedescendant");
    };
  }, [current, editor, listId]);

  return (
    <div
      className="z-50 max-h-72 w-60 max-w-[calc(100dvw-2rem)] overflow-y-auto rounded-xl border border-border bg-popover p-1 shadow-lg"
      data-slot="rich-text-editor-slash-menu"
    >
      {items.length > 0 ? (
        <Listbox
          activation="manual"
          aria-label={messages.insertBlock}
          className="max-h-none w-full border-0 bg-transparent p-0 shadow-none"
          id={listId}
          ref={list}
          tabIndex={-1}
          value={current?.id ?? null}
          virtualFocus
        >
          {items.map((item, itemIndex) => (
            <ListboxItem
              className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-selected:bg-accent data-selected:text-accent-foreground"
              id={`${listId}-${item.id}`}
              key={item.id}
              onClick={() => command(item)}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive({ index: itemIndex, query })}
              value={item.id}
            >
              <HugeiconsIcon aria-hidden className="size-4" icon={item.icon} strokeWidth={2} />
              {slashLabel(item, messages)}
            </ListboxItem>
          ))}
        </Listbox>
      ) : (
        <output className="block px-2 py-2 text-sm text-muted-foreground">
          {messages.noBlocks}
        </output>
      )}
    </div>
  );
};

export const RichTextEditorSlashMenu = () => {
  const { editor } = useRichTextEditor();
  const { hasImage, hasVideo, messages, openMediaDialog, rootRef } = useEditorSettings();
  const editable = useTiptapState(({ editor: instance }) => instance.isEditable);
  const optionsRef = useRef({ hasImage, hasVideo, messages, openMediaDialog });
  const activeRenderer = useRef<ReactRenderer<SlashListHandle, SlashListProps> | undefined>(
    undefined,
  );

  useEffect(() => {
    optionsRef.current = { hasImage, hasVideo, messages, openMediaDialog };
    activeRenderer.current?.updateProps({ messages });
  }, [hasImage, hasVideo, messages, openMediaDialog]);

  useEffect(() => {
    const container = rootRef.current;
    if (!editable || !container) {
      return;
    }
    const key = new PluginKey("richTextEditorSlashMenu");
    const plugin = Suggestion<SlashItem, SlashItem>({
      editor,
      // A modal dialog treats popups mounted on document.body as outside content.
      container,
      pluginKey: key,
      char: "/",
      startOfLine: true,
      allow: ({ range, state }) =>
        editor.isEditable && state.doc.resolve(range.from).parent.type.name === "paragraph",
      items: ({ query }) => {
        const search = query.trim().toLowerCase();
        const { hasImage: allowImage, hasVideo: allowVideo, messages: labels } = optionsRef.current;
        return slashItems.filter((item) => {
          const terms = slashSearchTerms.get(item.id) ?? [];
          if (
            !terms.some((term) => term.includes(search)) &&
            !slashLabel(item, labels).toLowerCase().includes(search)
          ) {
            return false;
          }
          if ("command" in item) {
            return item.command(editor.can().chain()).run();
          }
          return item.id === "image" ? allowImage : allowVideo;
        });
      },
      command: ({ range, props: item }) => {
        const chain = editor.chain().focus().deleteRange(range);
        if ("command" in item) {
          item.command(chain).run();
        } else {
          chain.run();
          optionsRef.current.openMediaDialog(item.id);
        }
      },
      render: () => {
        let renderer: ReactRenderer<SlashListHandle, SlashListProps> | undefined;
        let unmount: (() => void) | undefined;
        return {
          onStart: (props) => {
            renderer = new ReactRenderer(SlashList, {
              editor,
              props: { ...props, messages: optionsRef.current.messages },
            });
            activeRenderer.current = renderer;
            unmount = props.mount(renderer.element);
          },
          onUpdate: (props) =>
            renderer?.updateProps({
              ...props,
              messages: optionsRef.current.messages,
            }),
          onKeyDown: ({ event, view }) => {
            // IME owns Enter and the arrow keys while a candidate is being composed.
            if (event.isComposing || view.composing) {
              return false;
            }
            return renderer?.ref?.onKeyDown(event) ?? false;
          },
          onExit: () => {
            if (activeRenderer.current === renderer) {
              activeRenderer.current = undefined;
            }
            unmount?.();
            renderer?.destroy();
          },
        };
      },
    });
    // The suggestion must see Enter before the editor applies paragraph key bindings.
    editor.registerPlugin(plugin, (next, existing) => [next, ...existing]);
    return () => {
      if (!editor.isDestroyed) {
        exitSuggestion(editor.view, key);
        editor.unregisterPlugin(key);
      }
    };
  }, [editable, editor, rootRef]);

  return null;
};

export const RichTextEditorBubbleMenu = ({ className }: { className?: string }) => {
  const { messages } = useEditorSettings();
  const { editor } = useRichTextEditor();
  const editable = useTiptapState(({ editor: instance }) => instance.isEditable);
  if (!editable) {
    return null;
  }

  return (
    <BubbleMenu editor={editor} options={BUBBLE_MENU_OPTIONS} shouldShow={shouldShowBubbleMenu}>
      <Toolbar
        aria-label={messages.selection}
        className={cn(
          "flex items-center gap-0.5 rounded-xl border bg-popover p-1 text-popover-foreground shadow-md",
          className,
        )}
      >
        {markActions.map((action) => (
          <EditorActionButton action={action} key={action.label} />
        ))}
        <EditorLinkButton />
      </Toolbar>
    </BubbleMenu>
  );
};

export const RichTextEditorDragHandle = ({ className }: { className?: string }) => {
  const { messages } = useEditorSettings();
  const label = messages.dragBlock;
  const { editor } = useRichTextEditor();
  const editable = useTiptapState(({ editor: instance }) => instance.isEditable);
  if (!editable) {
    return null;
  }

  return (
    <DragHandle editor={editor} nested={false}>
      <Button
        aria-label={label}
        className={cn(
          "cursor-grab touch-none text-muted-foreground active:cursor-grabbing",
          className,
        )}
        size="icon-sm"
        tabIndex={-1}
        title={label}
        type="button"
        variant="ghost"
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={Drag01Icon} strokeWidth={2} />
      </Button>
    </DragHandle>
  );
};
