import { AgentComposer, AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import {
  AgentMessage,
  AgentStream,
  AgentStreamText,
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
