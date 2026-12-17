// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FeedbackActions } from "@workspace/ui/blocks/feedback-actions";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("selects a rating and clears it when pressed again", () => {
  const onChange = vi.fn();
  const labels = { up: "Helpful", down: "Not helpful" };
  const { rerender } = render(<FeedbackActions labels={labels} onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: "Helpful" }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith("up");
  rerender(<FeedbackActions labels={labels} rating="up" onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: "Helpful" }));
  expect(onChange.mock.calls).toEqual([["up"], [undefined]]);
});

it("names both rating buttons and exposes the selected rating without relying on color", () => {
  const html = renderToStaticMarkup(
    <FeedbackActions
      labels={{ up: "Helpful", down: "Not helpful" }}
      rating="down"
      onChange={() => {}}
    />,
  );
  expect(html).toMatch(/<button(?=[^>]*aria-label="Helpful")(?=[^>]*aria-pressed="false")/);
  expect(html).toMatch(/<button(?=[^>]*aria-label="Not helpful")(?=[^>]*aria-pressed="true")/);
});
