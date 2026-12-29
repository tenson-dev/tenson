import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@tenson/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tenson/ui/components/collapsible";
import { Textarea } from "@tenson/ui/components/textarea";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import { parseMcpJson } from "./mcp-json-import";

type ImportResult = ReturnType<typeof parseMcpJson>;

const example = `{
  "mcpServers": {
    "example": { "url": "https://example.com/mcp" }
  }
}`;

export function McpJsonImportPanel({
  editing,
  onFill,
}: {
  editing: boolean;
  onFill: (config: Exclude<ImportResult, { error: string }>) => void;
}) {
  const t = useTranslations("agent.mcp.json");
  const errorId = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState<ImportResult["error"]>();
  const [first, setFirst] = useState<string>();

  function fill() {
    const result = parseMcpJson(text);
    if (result.error) {
      setError(result.error);
      return;
    }
    onFill(result);
    // 原文可能含有明文凭据，回填后只在密码控件中保留。
    setText("");
    setFirst(result.multiple ? result.name : undefined);
  }

  return (
    <Collapsible className="space-y-3 rounded-xl border p-3">
      <CollapsibleTrigger
        type="button"
        className="group flex w-full cursor-pointer items-center justify-between text-sm font-medium"
      >
        {t("title")}
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          aria-hidden
          className="size-4 transition-transform group-aria-expanded:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3">
        {editing && <p className="text-sm text-muted-foreground">{t("overwrite")}</p>}
        <Textarea
          className="max-h-52 min-h-32 font-mono text-xs md:text-xs"
          aria-label={t("input")}
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          autoComplete="off"
          data-agent-secret
          spellCheck={false}
          placeholder={example}
          value={text}
          onValueChange={(value) => {
            setError(undefined);
            setFirst(undefined);
            setText(value);
          }}
        />
        {error && (
          <p role="alert" id={errorId} className="text-sm text-destructive">
            {t(error)}
          </p>
        )}
        <Button type="button" variant="outline" size="sm" disabled={!text.trim()} onClick={fill}>
          {t("fill")}
        </Button>
      </CollapsibleContent>
      {first && (
        <output className="block text-sm wrap-anywhere text-muted-foreground">
          {t("multiple", { name: first })}
        </output>
      )}
    </Collapsible>
  );
}
