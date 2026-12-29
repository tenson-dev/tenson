// @vitest-environment happy-dom
import { ConfirmDialog } from "@tenson/ui/blocks/confirm-dialog";
import { cleanup, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it, vi } from "vitest";

let approved = false;
const agent = createAgent({ allow: (step) => !step.confirm || approved });
afterEach(() => {
  approved = false;
  cleanup();
});

it.each([
  ["zh-CN", "default", "发布公告", "所有用户都将看到这条公告。", "确认", "取消"],
  [
    "en-US",
    "destructive",
    "Delete file",
    "This permanently deletes the file.",
    "Confirm",
    "Cancel",
  ],
  ["ja-JP", "default", "お知らせを公開", "全ユーザーに公開されます。", "確認", "キャンセル"],
] as const)(
  "requires approval for the %s %s confirmation and leaves cancel available",
  async (locale, variant, title, description, confirm, cancel) => {
    const confirmed = vi.fn();
    const setOpen = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={setOpen}
        locale={locale}
        title={title}
        description={description}
        onConfirm={confirmed}
        variant={variant}
      />,
    );
    const snapshot = agent.snapshot().filter((entry) => !entry.offPage);
    expect(snapshot.find((entry) => entry.label === confirm)?.confirm).toBe(description);
    expect(snapshot.map((entry) => entry.label)).toContain(cancel);
    const request = { steps: [{ ref: confirm, action: "press" }] };
    expect((await agent.act(request)).ok).toBe(false);
    expect((await agent.act({ steps: [{ ref: cancel, action: "press" }] })).ok).toBe(true);
    expect(setOpen).toHaveBeenCalledWith(false);
    expect(confirmed).not.toHaveBeenCalled();
    approved = true;
    const result = await agent.act(request);
    expect(result.ok, result.error?.message).toBe(true);
    expect(confirmed).toHaveBeenCalledOnce();
  },
);

it.each([
  ["", true, "发布公告"],
  ["  ", true, "发布公告"],
  ["通知所有用户", "", "发布公告"],
  ["通知所有用户", "  ", "发布公告"],
  ["  通知所有用户  ", true, "通知所有用户"],
  ["通知所有用户", "  立即发布  ", "立即发布"],
] as const)(
  "resolves the localized consequence for description %j and agentConfirm %j",
  (description, agentConfirm, expected) => {
    render(
      <ConfirmDialog
        open
        locale="zh-CN"
        title="发布公告"
        description={description}
        agentConfirm={agentConfirm}
        onOpenChange={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", { name: "确认" });
    expect(button.getAttribute("data-agent-confirm")).toBe(expected);
    expect(
      agent.snapshot().find((entry) => !entry.offPage && entry.label === "确认")?.confirm,
    ).toBe(expected);
  },
);

it("lets a caller override the consequence and explicitly turn off confirmation", async () => {
  const confirmed = vi.fn();
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    title: "Run now",
    confirmText: "Start run",
    onConfirm: confirmed,
  };
  const { rerender } = render(<ConfirmDialog {...props} agentConfirm="Starts a new run." />);
  const confirmation = () =>
    agent.snapshot().find((entry) => !entry.offPage && entry.label === "Start run");
  expect(confirmation()?.confirm).toBe("Starts a new run.");
  const request = { steps: [{ ref: "Start run", action: "press" }] };
  expect((await agent.act(request)).ok).toBe(false);
  expect(confirmed).not.toHaveBeenCalled();
  rerender(<ConfirmDialog {...props} agentConfirm={false} variant="destructive" />);
  expect(confirmation()?.confirm).toBeUndefined();
  const result = await agent.act(request);
  expect(result.ok, result.error?.message).toBe(true);
  expect(confirmed).toHaveBeenCalledOnce();
});
