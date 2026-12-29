// @vitest-environment happy-dom
import { InputGroupTextarea } from "@tenson/ui/components/input-group";
import { Textarea } from "@tenson/ui/components/textarea";
import { cleanup, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

const agent = createAgent();
afterEach(cleanup);

it.each([Textarea, InputGroupTextarea])(
  "lets an agent edit a named, controlled %s",
  async (Control) => {
    function Notes() {
      const [notes, setNotes] = useState("");
      return <Control aria-label="Notes" value={notes} onValueChange={setNotes} />;
    }
    render(<Notes />);
    expect(
      agent
        .snapshot()
        .filter((entry) => !entry.offPage)
        .map((entry) => entry.label),
    ).toEqual(["Notes"]);
    const result = await agent.act({
      steps: [{ ref: "Notes", action: "setValue", args: ["First\nSecond"] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Notes" }).value).toBe(
      "First\nSecond",
    );
  },
);
