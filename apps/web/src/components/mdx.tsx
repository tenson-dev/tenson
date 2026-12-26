import { Accordion, Accordions } from "fumadocs-ui/components/accordion";
import { Callout } from "fumadocs-ui/components/callout";
import { Card, Cards } from "fumadocs-ui/components/card";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import { File, Files, Folder } from "fumadocs-ui/components/files";
import { ImageZoom } from "fumadocs-ui/components/image-zoom";
import { Step, Steps } from "fumadocs-ui/components/steps";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import { TypeTable } from "fumadocs-ui/components/type-table";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { Terminal } from "lucide-react";
import type { MDXComponents } from "mdx/types";
import { createContext, isValidElement, use, type ComponentProps } from "react";

import { withBasePath } from "@/lib/base-path";

import { InteractiveTopology } from "./interactive-topology";

function DocCodeBlock({ children, title, className, ...props }: ComponentProps<typeof CodeBlock>) {
  const language = isValidElement<{ className?: string }>(children)
    ? children.props.className?.match(/(?:^|\s)language-(\S+)/)?.[1]
    : undefined;
  const label = !language || language === "plaintext" ? "TEXT" : language.toUpperCase();

  return (
    <CodeBlock
      {...props}
      data-language={label}
      className={`doc-code ${className ?? ""}`}
      icon={<Terminal className="doc-code-icon" aria-hidden="true" />}
      title={
        <span className="doc-code-caption">
          <span className="doc-code-language">{label}</span>
          {title && <span className="truncate">{title}</span>}
        </span>
      }
    >
      <Pre>{children}</Pre>
    </CodeBlock>
  );
}

const InsideSteps = createContext(false);

function DocHeading({ children, ...props }: ComponentProps<"h2">) {
  // 步骤标记已展示序号，目录和 Markdown 仍保留原始标题。
  const inSteps = use(InsideSteps);
  return (
    <defaultMdxComponents.h2 {...props}>
      {inSteps && typeof children === "string" ? children.replace(/^\d+\. /, "") : children}
    </defaultMdxComponents.h2>
  );
}

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    pre: DocCodeBlock,
    Topology: InteractiveTopology,
    Requirements: (props: ComponentProps<"div">) => (
      <div className="requirements not-prose" {...props} />
    ),
    h2: DocHeading,
    table: (props: ComponentProps<"table">) => (
      <defaultMdxComponents.table {...props} className="doc-table" />
    ),
    Callout: (props: ComponentProps<typeof Callout>) => (
      <Callout {...props} className="doc-callout" />
    ),
    Steps: (props: ComponentProps<typeof Steps>) => (
      <InsideSteps value={true}>
        <Steps {...props} />
      </InsideSteps>
    ),
    Step,
    Tabs: (props: ComponentProps<typeof Tabs>) => <Tabs className="doc-tabs" {...props} />,
    // 静态 HTML 也要包含未选中面板中的配置与命令。
    Tab: (props: ComponentProps<typeof Tab>) => <Tab keepMounted {...props} />,
    Accordion,
    Accordions: (props: ComponentProps<typeof Accordions>) => (
      <Accordions className="doc-accordions" {...props} />
    ),
    Files: (props: ComponentProps<typeof Files>) => <Files className="doc-files" {...props} />,
    File,
    Folder,
    TypeTable: (props: ComponentProps<typeof TypeTable>) => (
      <TypeTable className="doc-types" {...props} />
    ),
    ImageZoom: ({ src, caption, ...props }: ComponentProps<typeof ImageZoom>) => (
      <figure className="doc-screenshot not-prose">
        <ImageZoom
          loading="lazy"
          {...props}
          src={typeof src === "string" ? withBasePath(src) : src}
          caption={caption}
        />
        {caption && <figcaption>{caption}</figcaption>}
      </figure>
    ),
    Cards: (props: ComponentProps<typeof Cards>) => <Cards {...props} className="doc-cards" />,
    Card,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
