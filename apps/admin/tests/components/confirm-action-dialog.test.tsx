// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Button } from "@tenson/ui/components/button";
import { cleanup, render } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { ConfirmActionDialog } from "@/components/feedback/confirm-action-dialog";
import { useConfirmAction } from "@/lib/hooks/confirm-action";

const agent = createAgent();

afterEach(cleanup);

it("applies the requested agent confirmation policy to the current target", async () => {
  const save = vi.fn(async (_target: string) => true);
  const client = new QueryClient();
  onTestFinished(() => client.clear());
  function Form({ agentConfirm }: { agentConfirm?: string | boolean }) {
    const controller = useConfirmAction<string>();
    return (
      <>
        <Button onClick={() => controller.request("Alpha")}>Publish</Button>
        <ConfirmActionDialog
          controller={controller}
          title={(target) => `Publish ${target}?`}
          variant="default"
          agentConfirm={agentConfirm}
          confirmText="Publish now"
          onConfirm={save}
        />
      </>
    );
  }
  const { rerender } = render(<Form />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const open = await agent.act({ steps: [{ ref: "Publish", action: "press" }] });
  expect(open.ok, open.error?.message).toBe(true);
  const confirmation = () => agent.snapshot().find((entry) => entry.label === "Publish now");
  expect(confirmation()?.confirm).toBe("Publish Alpha?");
  const request = { steps: [{ ref: "Publish now", action: "press" }] };
  expect((await agent.act(request)).ok).toBe(false);
  expect(save).not.toHaveBeenCalled();
  rerender(<Form agentConfirm="Publishes to all users." />);
  expect(confirmation()?.confirm).toBe("Publishes to all users.");
  rerender(<Form agentConfirm={false} />);
  const result = await agent.act(request);
  expect(result.ok, result.error?.message).toBe(true);
  expect(save).toHaveBeenCalledWith("Alpha", expect.any(Function));
});
