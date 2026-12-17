// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { AgentComposer, AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import {
  AgentMessage,
  AgentStream,
  AgentStreamText,
} from "@workspace/ui/blocks/agent-stream-parts";
import { QuotaMeter } from "@workspace/ui/blocks/quota-meter";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("sends a trimmed message once, clears the draft, and lets the User stop or close", () => {
  const agent = createAgent();
  const onSend = vi.fn(),
    onStop = vi.fn(),
    onClose = vi.fn();
  const copilot = (streaming: boolean) => (
    <UiLocaleProvider locale="en-US">
      <AgentCopilot title="Copilot" description="Ask a question" onClose={onClose}>
        <AgentComposer
          labels={{ message: "Message", send: "Send", stop: "Stop" }}
          streaming={streaming}
          loading={false}
          onSend={onSend}
          onStop={onStop}
        />
      </AgentCopilot>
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
    <AgentStream status={error ? undefined : "Writing"} error={error}>
      <AgentMessage author="Assistant" user={false}>
        <AgentStreamText text={text} />
      </AgentMessage>
    </AgentStream>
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
  const { rerender } = render(<QuotaMeter label="Usage" used={0} limit={1000} />);
  expect(screen.getByRole("progressbar", { name: "Usage" }).getAttribute("aria-valuenow")).toBe(
    "0",
  );
  rerender(<QuotaMeter label="Usage" used={1200} limit={1000} locale="en-US" />);
  const bar = screen.getByRole("progressbar", { name: "Usage" });
  expect(bar.getAttribute("aria-valuenow")).toBe("1000");
  expect(bar.getAttribute("aria-valuetext")).toBe("1,200 / 1,000");
  expect(screen.getByText("1,200 / 1,000")).toBeDefined();
});
