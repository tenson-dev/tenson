import { FeedbackActions } from "@workspace/ui/blocks/feedback-actions";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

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
