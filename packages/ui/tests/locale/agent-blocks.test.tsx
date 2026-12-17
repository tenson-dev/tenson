import { AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import { AgentStream } from "@workspace/ui/blocks/agent-stream-parts";
import { QuotaMeter } from "@workspace/ui/blocks/quota-meter";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

it.each([
  ["zh-CN", "关闭", "用量", "正在生成"],
  ["en-US", "Close", "Usage", "Generating"],
  ["ja-JP", "閉じる", "使用量", "生成中"],
])(
  "uses the %s close label alongside the supplied stream status and quota label",
  (locale, close, label, status) => {
    const html = renderToStaticMarkup(
      <UiLocaleProvider locale={locale}>
        <AgentCopilot title="Copilot" description="" onClose={vi.fn()}>
          <AgentStream status={status}>
            <QuotaMeter label={label} used={1000} limit={2000} />
          </AgentStream>
        </AgentCopilot>
      </UiLocaleProvider>,
    );
    expect(html).toContain(`aria-label="${close}"`);
    expect(html).toContain(status);
    expect(html).toContain(label);
    expect(html).toContain('aria-valuetext="1,000 / 2,000"');
  },
);
