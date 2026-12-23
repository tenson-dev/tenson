import { ChatDrawer, ChatStream } from "@tenson/ui/ai-elements/chat";
import { ContextMeter } from "@tenson/ui/ai-elements/context";
import { ChatMessage, MessageCopyButton, MessageText } from "@tenson/ui/ai-elements/message";
import { PromptInput } from "@tenson/ui/ai-elements/prompt-input";
import { Reasoning } from "@tenson/ui/ai-elements/reasoning";
import { SuggestionEmptyState } from "@tenson/ui/ai-elements/suggestion";
import { ToolCallTrace } from "@tenson/ui/ai-elements/tool-call";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

it("includes the composer and a named quota in the server-rendered dialog", () => {
  const html = renderToStaticMarkup(
    <UiLocaleProvider locale="ja-JP-u-nu-fullwide">
      <ChatDrawer title="アシスタント" description="質問する" onClose={vi.fn()}>
        <ContextMeter label="使用量" used={1250} limit={2000} />
        <PromptInput
          labels={{ message: "メッセージ", send: "送信", stop: "停止" }}
          loading={false}
          streaming={false}
          onSend={vi.fn()}
          onStop={vi.fn()}
        />
      </ChatDrawer>
    </UiLocaleProvider>,
  );
  expect(html).toContain('role="dialog"');
  expect(html).toContain("メッセージ");
  expect(html).toContain("使用量");
  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-valuenow="1250"');
  expect(html).toContain('aria-valuemax="2000"');
  expect(html).toContain('aria-valuetext="１,２５０ / ２,０００"');
});

it("renders author and escaped message text in a polite transcript on the server", () => {
  const html = renderToStaticMarkup(
    <ChatStream>
      <ChatMessage author="田中" user>
        <MessageText text="<b>Hello</b>" />
      </ChatMessage>
    </ChatStream>,
  );
  expect(html).toContain('role="log"');
  expect(html).toContain('aria-live="polite"');
  expect(html).toContain("田中");
  expect(html).toContain("&lt;b&gt;Hello&lt;/b&gt;");
});

it("renders empty state suggestions, collapsible reasoning, tool trace, and copy control on the server", () => {
  const html = renderToStaticMarkup(
    <UiLocaleProvider locale="en-US">
      <ChatStream
        emptyState={
          <SuggestionEmptyState
            title="Start a conversation"
            description="Pick a starter prompt"
            suggestions={["Export report"]}
            onSelectSuggestion={vi.fn()}
          />
        }
      >
        <ChatMessage author="Assistant" user={false} actions={<MessageCopyButton text="Answer" />}>
          <Reasoning text="Checking permissions" streaming />
          <ToolCallTrace title="Lookup users" status="running" details='{"deptId":1}' />
          <MessageText text="Answer" />
        </ChatMessage>
      </ChatStream>
    </UiLocaleProvider>,
  );
  expect(html).toContain("Start a conversation");
  expect(html).toContain("Export report");
  expect(html).toContain("Thinking…");
  expect(html).toContain("Checking permissions");
  expect(html).toContain("Lookup users");
  expect(html).toContain('data-status="running"');
  expect(html).toContain('aria-label="Copy"');
  expect(html).toContain("group-has-data-[slot=message-footer]/message:translate-y-0");
});

it("renders Markdown formatting in MessageText without interpreting raw HTML", () => {
  const html = renderToStaticMarkup(
    <UiLocaleProvider locale="en-US">
      <MessageText
        text={
          "Total: **0 users** in `HQ`.\n\n- Check **audit** logs\n- Escape <b>raw</b>\n\n```sql\nSELECT 1;\n```"
        }
      />
    </UiLocaleProvider>,
  );
  expect(html).toContain("<strong");
  expect(html).toContain("0 users");
  expect(html).toContain("<code");
  expect(html).toContain("HQ");
  expect(html).toContain("<ul");
  expect(html).toContain("SELECT 1;");
  expect(html).toContain("&lt;b&gt;raw&lt;/b&gt;");
  expect(html).not.toContain("<b>raw</b>");
});
