import { ChatDrawer, ChatStream } from "@tenson/ui/ai-elements/chat";
import { ContextMeter } from "@tenson/ui/ai-elements/context";
import { ChatMessage, MessageCopyButton, MessageText } from "@tenson/ui/ai-elements/message";
import { PromptInput } from "@tenson/ui/ai-elements/prompt-input";
import { Reasoning } from "@tenson/ui/ai-elements/reasoning";
import { SuggestionEmptyState } from "@tenson/ui/ai-elements/suggestion";
import { ToolCallTrace } from "@tenson/ui/ai-elements/tool-call";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("sends a trimmed message once, clears the draft, and lets the User stop or close", () => {
  const agent = createAgent();
  const onSend = vi.fn(),
    onStop = vi.fn(),
    onClose = vi.fn();
  const copilot = (streaming: boolean) => (
    <UiLocaleProvider locale="en-US">
      <ChatDrawer title="Copilot" description="Ask a question" onClose={onClose}>
        <PromptInput
          labels={{ message: "Message", send: "Send", stop: "Stop" }}
          streaming={streaming}
          loading={false}
          onSend={onSend}
          onStop={onStop}
        />
      </ChatDrawer>
    </UiLocaleProvider>
  );
  const { rerender } = render(copilot(false));
  expect(screen.getByRole("dialog", { name: "Copilot" })).toBeDefined();
  expect(agent.snapshot().map((item) => item.label)).toEqual(
    expect.arrayContaining(["Copilot", "Send", "Close"]),
  );
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const send = screen.getByRole("button", { name: "Send" });
  fireEvent.change(box, { target: { value: "  " } });
  fireEvent.click(send);
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.change(box, { target: { value: "  Hello  " } });
  fireEvent.click(send);
  expect(onSend).toHaveBeenCalledExactlyOnceWith("Hello");
  expect(box.value).toBe("");
  rerender(copilot(true));
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(onStop).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("updates the live transcript and replaces generation status with an alert on failure", () => {
  const stream = (text: string, error?: string) => (
    <ChatStream status={error ? undefined : "Writing"} error={error}>
      <ChatMessage author="Assistant" user={false}>
        <MessageText text={text} />
      </ChatMessage>
    </ChatStream>
  );
  const { rerender } = render(stream("Hel"));
  const log = screen.getByRole("log");
  expect(log.textContent).toContain("Hel");
  expect(screen.getByRole("status").textContent).toBe("Writing");
  rerender(stream("Hello", "Connection lost"));
  expect(log.textContent).toContain("Hello");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("Connection lost");
});

it("keeps a named, bounded progress bar while announcing the actual overage", () => {
  const { rerender } = render(<ContextMeter label="Usage" used={0} limit={1000} />);
  expect(screen.getByRole("progressbar", { name: "Usage" }).getAttribute("aria-valuenow")).toBe(
    "0",
  );
  rerender(<ContextMeter label="Usage" used={1200} limit={1000} locale="en-US" />);
  const bar = screen.getByRole("progressbar", { name: "Usage" });
  expect(bar.getAttribute("aria-valuenow")).toBe("1000");
  expect(bar.getAttribute("aria-valuetext")).toBe("1,200 / 1,000");
  expect(screen.getByText("1,200 / 1,000")).toBeDefined();
});

it("supports Enter to submit, Shift+Enter newline, starter suggestions, collapsible trace, and reply copy", async () => {
  const onSend = vi.fn();
  const onSuggest = vi.fn();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  render(
    <UiLocaleProvider locale="en-US">
      <ChatDrawer title="Copilot" description="Ask a question" onClose={vi.fn()}>
        <ChatStream
          emptyState={
            <SuggestionEmptyState
              title="Ready"
              description="Try one below"
              suggestions={["Run audit"]}
              onSelectSuggestion={onSuggest}
            />
          }
        >
          <ChatMessage author="Assistant" user={false} actions={<MessageCopyButton text="Done" />}>
            <Reasoning text="Step 1" />
            <ToolCallTrace title="Tool trace" details='{"ok":true}' />
            <MessageText text="Done" />
          </ChatMessage>
        </ChatStream>
        <PromptInput
          labels={{ message: "Message", send: "Send", stop: "Stop" }}
          loading={false}
          streaming={false}
          onSend={onSend}
          onStop={vi.fn()}
        />
      </ChatDrawer>
    </UiLocaleProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Run audit" }));
  expect(onSuggest).toHaveBeenCalledExactlyOnceWith("Run audit");

  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "Line 1" } });
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
  expect(onSend).not.toHaveBeenCalled();

  fireEvent.keyDown(box, { key: "Enter", isComposing: true });
  expect(onSend).not.toHaveBeenCalled();

  fireEvent.keyDown(box, { key: "Enter" });
  expect(onSend).toHaveBeenCalledExactlyOnceWith("Line 1");
  expect(box.value).toBe("");

  fireEvent.click(screen.getByRole("button", { name: /Thought process/ }));
  expect(screen.getByText("Step 1")).toBeDefined();

  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(writeText).toHaveBeenCalledExactlyOnceWith("Done");
  expect(await screen.findByRole("button", { name: "Copied" })).toBeDefined();
});

it("scrolls the message viewport to the bottom when streaming starts", () => {
  const { rerender, container } = render(
    <UiLocaleProvider locale="en-US">
      <ChatStream streaming={false}>
        <ChatMessage author="You" user>
          <MessageText text="First" />
        </ChatMessage>
      </ChatStream>
    </UiLocaleProvider>,
  );
  const viewport = container.querySelector<HTMLElement>("[data-slot='message-scroller-viewport']");
  expect(viewport).not.toBeNull();
  Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 900 });
  Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 300 });
  const scrollTo = vi.fn();
  viewport!.scrollTo = scrollTo;

  rerender(
    <UiLocaleProvider locale="en-US">
      <ChatStream streaming>
        <ChatMessage author="You" user>
          <MessageText text="First" />
        </ChatMessage>
        <ChatMessage author="You" user>
          <MessageText text="Second" />
        </ChatMessage>
      </ChatStream>
    </UiLocaleProvider>,
  );

  expect(scrollTo).toHaveBeenCalledWith({ top: 600, behavior: "auto" });
});

it("supports controlled draft state, overlay slot, and intercepting Enter via onTextareaKeyDown", () => {
  const onSend = vi.fn();
  const onChange = vi.fn();
  const onKeyDown = vi.fn((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter") event.preventDefault();
  });

  render(
    <UiLocaleProvider locale="en-US">
      <PromptInput
        labels={{ message: "Message", send: "Send", stop: "Stop" }}
        loading={false}
        streaming={false}
        value="/dept"
        onValueChange={onChange}
        onTextareaKeyDown={onKeyDown}
        overlay={<section aria-label="Skills" />}
        onSend={onSend}
        onStop={vi.fn()}
      />
    </UiLocaleProvider>,
  );

  expect(screen.getByRole("region", { name: "Skills" })).toBeDefined();
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  expect(box.value).toBe("/dept");

  fireEvent.keyDown(box, { key: "Enter" });
  expect(onKeyDown).toHaveBeenCalledOnce();
  expect(onSend).not.toHaveBeenCalled();

  fireEvent.change(box, { target: { value: "/audit" } });
  expect(onChange).toHaveBeenCalledExactlyOnceWith("/audit");
});
