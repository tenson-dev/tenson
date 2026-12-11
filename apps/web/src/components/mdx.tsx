import { Callout } from "fumadocs-ui/components/callout";
import { Card, Cards } from "fumadocs-ui/components/card";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import { Step, Steps } from "fumadocs-ui/components/steps";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { Terminal } from "lucide-react";
import type { MDXComponents } from "mdx/types";
import { createContext, isValidElement, use, type ComponentProps } from "react";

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
    Cards: (props: ComponentProps<typeof Cards>) => <Cards {...props} className="doc-cards" />,
    Card,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
