import { Callout } from "fumadocs-ui/components/callout";
import { Card, Cards } from "fumadocs-ui/components/card";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import { Step, Steps } from "fumadocs-ui/components/steps";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { Terminal } from "lucide-react";
import type { MDXComponents } from "mdx/types";
import { isValidElement, type ComponentProps } from "react";

function DocCodeBlock({ children, title, className, ...props }: ComponentProps<typeof CodeBlock>) {
  const language = isValidElement<{ className?: string }>(children)
    ? children.props.className?.match(/(?:^|\s)language-(\S+)/)?.[1]
    : undefined;
  const label = !language || language === "plaintext" ? "TEXT" : language.toUpperCase();

  return (
    <CodeBlock
      {...props}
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

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    pre: DocCodeBlock,
    table: (props: ComponentProps<"table">) => (
      <defaultMdxComponents.table {...props} className="doc-table" />
    ),
    Callout: (props: ComponentProps<typeof Callout>) => (
      <Callout {...props} className="doc-callout" />
    ),
    Steps,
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
