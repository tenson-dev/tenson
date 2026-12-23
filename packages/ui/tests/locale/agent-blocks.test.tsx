import { ChatDrawer, ChatStream } from "@tenson/ui/ai-elements/chat";
import { ContextMeter } from "@tenson/ui/ai-elements/context";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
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
        <ChatDrawer title="Copilot" description="" onClose={vi.fn()}>
          <ChatStream status={status}>
            <ContextMeter label={label} used={1000} limit={2000} />
          </ChatStream>
        </ChatDrawer>
      </UiLocaleProvider>,
    );
    expect(html).toContain(`aria-label="${close}"`);
    expect(html).toContain(status);
    expect(html).toContain(label);
    expect(html).toContain('aria-valuetext="1,000 / 2,000"');
  },
);
