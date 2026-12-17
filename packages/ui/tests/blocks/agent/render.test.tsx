import { AgentComposer, AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import {
  AgentCopyButton,
  AgentEmptyState,
  AgentMessage,
  AgentReasoning,
  AgentStream,
  AgentStreamText,
  AgentToolTrace,
} from "@workspace/ui/blocks/agent-stream-parts";
import { QuotaMeter } from "@workspace/ui/blocks/quota-meter";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

it("includes the composer and a named quota in the server-rendered dialog", () => {
  const html = renderToStaticMarkup(
    <UiLocaleProvider locale="ja-JP-u-nu-fullwide">
      <AgentCopilot title="アシスタント" description="質問する" onClose={vi.fn()}>
        <QuotaMeter label="使用量" used={1250} limit={2000} />
        <AgentComposer
          labels={{ message: "メッセージ", send: "送信", stop: "停止" }}
          loading={false}
          streaming={false}
          onSend={vi.fn()}
          onStop={vi.fn()}
        />
      </AgentCopilot>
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
    <AgentStream>
      <AgentMessage author="田中" user>
        <AgentStreamText text="<b>Hello</b>" />
      </AgentMessage>
    </AgentStream>,
  );
  expect(html).toContain('role="log"');
  expect(html).toContain('aria-live="polite"');
  expect(html).toContain("田中");
  expect(html).toContain("&lt;b&gt;Hello&lt;/b&gt;");
});

it("renders empty state suggestions, collapsible reasoning, tool trace, and copy control on the server", () => {
  const html = renderToStaticMarkup(
    <UiLocaleProvider locale="en-US">
      <AgentStream
        emptyState={
          <AgentEmptyState
            title="Start a conversation"
            description="Pick a starter prompt"
            suggestions={["Export report"]}
            onSelectSuggestion={vi.fn()}
          />
        }
      >
        <AgentMessage author="Assistant" user={false} actions={<AgentCopyButton text="Answer" />}>
          <AgentReasoning text="Checking permissions" streaming />
          <AgentToolTrace title="Lookup users" status="running" details='{"deptId":1}' />
          <AgentStreamText text="Answer" />
        </AgentMessage>
      </AgentStream>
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

it("renders Markdown formatting in AgentStreamText without interpreting raw HTML", () => {
  const html = renderToStaticMarkup(
    <UiLocaleProvider locale="en-US">
      <AgentStreamText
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
