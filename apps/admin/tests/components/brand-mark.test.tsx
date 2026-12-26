import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { AuthBrand, BrandMark } from "@/components/layout/brand-mark";

it("pairs the Tenson icon with the sidebar title and uses the full wordmark on sign-in", () => {
  const brand = { siteName: "Tenson", logoUrl: "" };
  expect(renderToStaticMarkup(<BrandMark {...brand} />)).toContain('src="/favicon.svg"');
  expect(renderToStaticMarkup(<AuthBrand {...brand} />)).toContain('src="/tenson.svg"');
});

it("respects a custom logo even when the site keeps the default name", () => {
  const brand = { siteName: "Tenson", logoUrl: "/company.svg" };
  expect(renderToStaticMarkup(<BrandMark {...brand} />)).toContain('src="/company.svg"');
  expect(renderToStaticMarkup(<AuthBrand {...brand} />)).toContain('src="/company.svg"');
});

it("keeps the initial and sign-in name for a renamed site without a logo", () => {
  const brand = { siteName: "North Star", logoUrl: "" };
  expect(renderToStaticMarkup(<BrandMark {...brand} />)).toContain(">N</span>");
  expect(renderToStaticMarkup(<AuthBrand {...brand} />)).toContain(">North Star</p>");
});
