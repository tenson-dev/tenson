import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { type JSONContent, Tiptap, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { cn } from "cn";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "./button";

export interface RichTextMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface RichTextNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichTextNode[];
  marks?: RichTextMark[];
  text?: string;
}

export interface RichTextDoc {
  type: "doc";
  content?: RichTextNode[];
}

export const EMPTY_RICH_TEXT_DOC: RichTextDoc = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function normalizeSafeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_LINK_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function toRichTextDoc(raw: JSONContent): RichTextDoc {
  const content = Array.isArray(raw.content)
    ? (raw.content.filter((node) => typeof node.type === "string") as RichTextNode[])
    : [{ type: "paragraph" }];
  return {
    type: "doc",
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}

function hasMeaningfulDocContent(doc: RichTextDoc | null | undefined): boolean {
  if (!doc || doc.type !== "doc" || !Array.isArray(doc.content)) {
    return false;
  }

  const walk = (nodes: readonly RichTextNode[]): boolean => {
    for (const node of nodes) {
      if (node.type === "text" && typeof node.text === "string" && node.text.trim().length > 0) {
        return true;
      }
      if (Array.isArray(node.content) && walk(node.content)) {
        return true;
      }
    }
    return false;
  };

  return walk(doc.content);
}

function createSharedExtensions(options: { editable: boolean; placeholder?: string }) {
  const base = [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: {
        openOnClick: !options.editable,
        autolink: options.editable,
        protocols: ["http", "https", "mailto"],
        isAllowedUri: (url) => normalizeSafeUrl(url) !== null,
        shouldAutoLink: (url) => normalizeSafeUrl(url) !== null,
        HTMLAttributes: {
          rel: "noopener noreferrer",
          target: "_blank",
        },
      },
    }),
    TableKit.configure({
      table: {
        resizable: false,
      },
    }),
  ];

  if (options.editable && options.placeholder) {
    return [...base, Placeholder.configure({ placeholder: options.placeholder })];
  }
  return base;
}

function ToolbarButton({
  active = false,
  disabled = false,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "inline-flex h-7 min-w-7 items-center justify-center rounded-md px-2 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-40",
        active
          ? "bg-primary text-primary-foreground"
          : "text-foreground hover:bg-muted focus-visible:bg-muted",
      )}
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}

export interface RichTextEditorProps {
  value: RichTextDoc;
  onChange: (doc: RichTextDoc) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  minHeightClassName?: string;
  ariaLabel?: string;
}

/**
 * Shared Tiptap 3 rich-text editor (`@workspace/ui`) backed natively by ProseMirror/Tiptap JSON
 * with SSR-safe initialization (`immediatelyRender: false`), headings, lists, emphasis, safe
 * links, code blocks, and tables.
 */
export function RichTextEditor({
  value,
  onChange,
  placeholder = "请输入正文内容...",
  disabled = false,
  className,
  minHeightClassName = "min-h-60",
  ariaLabel = "富文本编辑器",
}: RichTextEditorProps) {
  const serializedValue = useMemo(() => JSON.stringify(value), [value]);
  const lastEmittedJsonRef = useRef<string>(serializedValue);
  const onChangeRef = useRef(onChange);
  const [linkBarOpen, setLinkBarOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const extensions = useMemo(
    () => createSharedExtensions({ editable: true, placeholder }),
    [placeholder],
  );

  const editor = useEditor({
    extensions,
    content: value,
    editable: !disabled,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        "aria-label": ariaLabel,
        class: cn("tiptap-content px-3.5 py-3 text-sm outline-none", minHeightClassName),
      },
    },
    onUpdate: ({ editor: activeEditor }) => {
      const nextDoc = toRichTextDoc(activeEditor.getJSON());
      lastEmittedJsonRef.current = JSON.stringify(nextDoc);
      onChangeRef.current(nextDoc);
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor) return;
    if (serializedValue === lastEmittedJsonRef.current) return;
    const currentJson = JSON.stringify(toRichTextDoc(editor.getJSON()));
    if (currentJson !== serializedValue) {
      lastEmittedJsonRef.current = serializedValue;
      editor.commands.setContent(value, { emitUpdate: false });
    }
  }, [editor, value, serializedValue]);

  const toolbarState = useEditorState({
    editor,
    selector: (snapshot) => {
      const current = snapshot.editor;
      if (!current) {
        return {
          h1: false,
          h2: false,
          h3: false,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          code: false,
          bulletList: false,
          orderedList: false,
          blockquote: false,
          codeBlock: false,
          link: false,
          inTable: false,
          canUndo: false,
          canRedo: false,
          currentHref: "",
        };
      }
      const linkAttrs = current.getAttributes("link") as { href?: unknown };
      return {
        h1: current.isActive("heading", { level: 1 }),
        h2: current.isActive("heading", { level: 2 }),
        h3: current.isActive("heading", { level: 3 }),
        bold: current.isActive("bold"),
        italic: current.isActive("italic"),
        underline: current.isActive("underline"),
        strike: current.isActive("strike"),
        code: current.isActive("code"),
        bulletList: current.isActive("bulletList"),
        orderedList: current.isActive("orderedList"),
        blockquote: current.isActive("blockquote"),
        codeBlock: current.isActive("codeBlock"),
        link: current.isActive("link"),
        inTable: current.isActive("table"),
        canUndo: current.can().undo(),
        canRedo: current.can().redo(),
        currentHref: typeof linkAttrs.href === "string" ? linkAttrs.href : "",
      };
    },
  });

  const handleOpenLinkBar = () => {
    setLinkError(null);
    setLinkUrl(toolbarState?.currentHref || "");
    setLinkBarOpen((prev) => !prev);
  };

  const handleApplyLink = () => {
    if (!editor || disabled) return;
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setLinkBarOpen(false);
      setLinkError(null);
      return;
    }
    const safeUrl = normalizeSafeUrl(trimmed);
    if (!safeUrl) {
      setLinkError("仅支持 http://、https:// 或 mailto: 协议链接");
      return;
    }

    if (editor.state.selection.empty && !editor.isActive("link")) {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "text",
          text: safeUrl,
          marks: [{ type: "link", attrs: { href: safeUrl } }],
        })
        .run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href: safeUrl }).run();
    }

    setLinkBarOpen(false);
    setLinkError(null);
  };

  const isDisabled = disabled || !editor;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border border-input bg-background focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
        disabled && "opacity-60",
        className,
      )}
      data-slot="rich-text-editor"
    >
      <div
        aria-label="富文本格式工具栏"
        className="flex flex-wrap items-center gap-1 border-b bg-muted/30 px-2 py-1.5"
        role="toolbar"
      >
        <ToolbarButton
          disabled={isDisabled || !toolbarState?.canUndo}
          label="撤销"
          onClick={() => editor?.chain().focus().undo().run()}
        >
          撤销
        </ToolbarButton>
        <ToolbarButton
          disabled={isDisabled || !toolbarState?.canRedo}
          label="重做"
          onClick={() => editor?.chain().focus().redo().run()}
        >
          重做
        </ToolbarButton>

        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />

        <ToolbarButton
          active={Boolean(toolbarState?.h1)}
          disabled={isDisabled}
          label="一级标题"
          onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
        >
          H1
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.h2)}
          disabled={isDisabled}
          label="二级标题"
          onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          H2
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.h3)}
          disabled={isDisabled}
          label="三级标题"
          onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          H3
        </ToolbarButton>

        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />

        <ToolbarButton
          active={Boolean(toolbarState?.bold)}
          disabled={isDisabled}
          label="加粗"
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <span className="font-bold">B</span>
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.italic)}
          disabled={isDisabled}
          label="斜体"
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <span className="italic">I</span>
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.underline)}
          disabled={isDisabled}
          label="下划线"
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
        >
          <span className="underline">U</span>
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.strike)}
          disabled={isDisabled}
          label="删除线"
          onClick={() => editor?.chain().focus().toggleStrike().run()}
        >
          <span className="line-through">S</span>
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.code)}
          disabled={isDisabled}
          label="行内代码"
          onClick={() => editor?.chain().focus().toggleCode().run()}
        >
          {"</>"}
        </ToolbarButton>

        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />

        <ToolbarButton
          active={Boolean(toolbarState?.bulletList)}
          disabled={isDisabled}
          label="无序列表"
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          • 列表
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.orderedList)}
          disabled={isDisabled}
          label="有序列表"
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        >
          1. 列表
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.blockquote)}
          disabled={isDisabled}
          label="引用"
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
        >
          引用
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.codeBlock)}
          disabled={isDisabled}
          label="代码块"
          onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
        >
          代码块
        </ToolbarButton>
        <ToolbarButton
          disabled={isDisabled}
          label="分隔线"
          onClick={() => editor?.chain().focus().setHorizontalRule().run()}
        >
          分隔线
        </ToolbarButton>

        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />

        <ToolbarButton
          active={Boolean(toolbarState?.link) || linkBarOpen}
          disabled={isDisabled}
          label="插入或编辑链接"
          onClick={handleOpenLinkBar}
        >
          链接
        </ToolbarButton>
        <ToolbarButton
          active={Boolean(toolbarState?.inTable)}
          disabled={isDisabled}
          label="插入 3x3 表格"
          onClick={() =>
            editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
        >
          插入表格
        </ToolbarButton>
      </div>

      {linkBarOpen && !disabled ? (
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/20 px-3 py-2 text-xs">
          <input
            aria-invalid={Boolean(linkError)}
            aria-label="链接地址"
            className="h-7 min-w-56 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
            disabled={isDisabled}
            inputMode="url"
            onChange={(event) => {
              setLinkUrl(event.target.value);
              setLinkError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleApplyLink();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setLinkBarOpen(false);
                setLinkError(null);
              }
            }}
            placeholder="https://example.com"
            type="text"
            value={linkUrl}
          />
          <Button disabled={isDisabled} onClick={handleApplyLink} size="xs" type="button">
            应用链接
          </Button>
          {toolbarState?.link ? (
            <Button
              disabled={isDisabled}
              onClick={() => {
                editor?.chain().focus().extendMarkRange("link").unsetLink().run();
                setLinkBarOpen(false);
                setLinkError(null);
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              移除链接
            </Button>
          ) : null}
          <Button
            disabled={isDisabled}
            onClick={() => {
              setLinkBarOpen(false);
              setLinkError(null);
            }}
            size="xs"
            type="button"
            variant="ghost"
          >
            关闭
          </Button>
          {linkError ? (
            <span className="w-full text-[11px] text-destructive" role="alert">
              {linkError}
            </span>
          ) : null}
        </div>
      ) : null}

      {toolbarState?.inTable ? (
        <div
          aria-label="表格操作工具栏"
          className="flex flex-wrap items-center gap-1 border-b bg-muted/15 px-2.5 py-1 text-xs"
          role="toolbar"
        >
          <span className="mr-1 text-[11px] text-muted-foreground">表格操作：</span>
          <ToolbarButton
            disabled={isDisabled}
            label="下方插入行"
            onClick={() => editor?.chain().focus().addRowAfter().run()}
          >
            +行
          </ToolbarButton>
          <ToolbarButton
            disabled={isDisabled}
            label="右侧插入列"
            onClick={() => editor?.chain().focus().addColumnAfter().run()}
          >
            +列
          </ToolbarButton>
          <ToolbarButton
            disabled={isDisabled}
            label="删除当前行"
            onClick={() => editor?.chain().focus().deleteRow().run()}
          >
            删行
          </ToolbarButton>
          <ToolbarButton
            disabled={isDisabled}
            label="删除当前列"
            onClick={() => editor?.chain().focus().deleteColumn().run()}
          >
            删列
          </ToolbarButton>
          <ToolbarButton
            disabled={isDisabled}
            label="删除整个表格"
            onClick={() => editor?.chain().focus().deleteTable().run()}
          >
            删表
          </ToolbarButton>
        </div>
      ) : null}

      {editor ? (
        <Tiptap editor={editor}>
          <Tiptap.Content />
        </Tiptap>
      ) : (
        <div
          className={cn("px-3.5 py-3 text-sm text-muted-foreground", minHeightClassName)}
          data-slot="rich-text-editor-ssr-placeholder"
        >
          {placeholder}
        </div>
      )}
    </div>
  );
}

export interface RichTextViewerProps {
  content: RichTextDoc | null | undefined;
  className?: string;
  emptyText?: string;
}

/**
 * Shared Tiptap 3 read-only renderer (`@workspace/ui`). Renders structured ProseMirror/Tiptap
 * JSON through the strict schema (`editable: false`, `immediatelyRender: false`) with zero
 * raw HTML parsing or `dangerouslySetInnerHTML`.
 */
export function RichTextViewer({
  content,
  className,
  emptyText = "暂无正文内容",
}: RichTextViewerProps) {
  const safeContent = content ?? EMPTY_RICH_TEXT_DOC;
  const serializedContent = useMemo(() => JSON.stringify(safeContent), [safeContent]);
  const extensions = useMemo(() => createSharedExtensions({ editable: false }), []);

  const editor = useEditor({
    extensions,
    content: safeContent,
    editable: false,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "tiptap-content outline-none text-sm",
      },
    },
  });

  useEffect(() => {
    if (!editor) return;
    const currentJson = JSON.stringify(toRichTextDoc(editor.getJSON()));
    if (currentJson !== serializedContent) {
      editor.commands.setContent(safeContent, { emitUpdate: false });
    }
  }, [editor, safeContent, serializedContent]);

  if (!hasMeaningfulDocContent(content)) {
    return <p className={cn("text-sm text-muted-foreground", className)}>{emptyText}</p>;
  }

  return (
    <div className={cn("w-full", className)} data-slot="rich-text-viewer">
      {editor ? (
        <Tiptap editor={editor}>
          <Tiptap.Content />
        </Tiptap>
      ) : (
        <div className="space-y-2 py-2" data-slot="rich-text-viewer-ssr-placeholder">
          <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
          <div className="h-4 w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-5/6 animate-pulse rounded bg-muted" />
        </div>
      )}
    </div>
  );
}
