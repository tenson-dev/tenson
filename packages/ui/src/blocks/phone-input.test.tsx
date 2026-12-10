import { PhoneInput } from "@workspace/ui/blocks/phone-input";
import { FieldLabel } from "@workspace/ui/components/field";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

it("renders a saved international phone number with a separately labeled country calling code", () => {
  const html = renderToStaticMarkup(
    <>
      <FieldLabel htmlFor="phone">手机号</FieldLabel>
      <PhoneInput
        defaultCountry="CN"
        id="phone"
        locale="zh-CN"
        onValueChange={() => {}}
        value="+12025550123"
      />
    </>,
  );

  expect(html).toContain('aria-label="国家/地区区号 美国 +1"');
  expect(html).toContain(">+1</span>");
  expect(html).toContain('for="phone"');
  expect(html).toContain('id="phone"');
  expect(html).toContain('type="tel"');
  expect(html).toContain('value="(202) 555-0123"');
  expect(html).not.toContain('data-slot="phone-input-country-flag"');
});

it("displays a decorative flag when enabled", () => {
  const html = renderToStaticMarkup(
    <PhoneInput defaultCountry="CN" onValueChange={() => {}} showFlags value={null} />,
  );

  expect(html).toMatch(/<svg[^>]*aria-hidden="true"[^>]*data-slot="phone-input-country-flag"/);
  expect(html).toContain('aria-label="国家/地区区号 中国 +86"');
});
