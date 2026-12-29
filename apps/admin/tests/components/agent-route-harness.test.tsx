// @vitest-environment happy-dom
import { Button } from "@tenson/ui/components/button";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { cleanup, render } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { FormDialog } from "@/components/form/form-dialog";

import { agent } from "../support/agent-confirmation";
import { expectNamedControls, openAgentForm } from "../support/agent-route-harness";

afterEach(cleanup);

function Page({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Create</Button>
      <ScrollArea>
        <Button disabled>Preview</Button>
      </ScrollArea>
      {open && (
        <FormDialog
          open
          onOpenChange={setOpen}
          onSubmit={vi.fn()}
          title="Create"
          submitLabel="Save"
        >
          {children}
        </FormDialog>
      )}
    </>
  );
}

it("reports an unnamed disabled button inside the active form", async () => {
  render(
    <Page>
      <Button disabled />
    </Page>,
  );
  await expect(openAgentForm("Create", ["Save"])).rejects.toThrow(/button .* has no name/);
});

it("reports a disabled button with the same name as another button inside the active form", async () => {
  render(
    <Page>
      <Button>Print</Button>
      <Button disabled>Print</Button>
    </Page>,
  );
  await expect(openAgentForm("Create", ["Save"])).rejects.toThrow(/Duplicate name: Print/);
});

it("keeps the disabled button inside the form separate from the background", async () => {
  render(
    <Page>
      <Button disabled>Preview</Button>
    </Page>,
  );
  const background = expectNamedControls(["Create", "Preview"])("Preview");
  const ref = (await openAgentForm("Create", ["Save"]))("Preview");
  expect(ref).not.toBe(background);
  expect(agent.snapshot().find((item) => item.ref === ref)?.disabled).toBe(true);
});
