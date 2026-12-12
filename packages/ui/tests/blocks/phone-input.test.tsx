import { PhoneInput } from "@workspace/ui/blocks/phone-input";
import { FieldLabel } from "@workspace/ui/components/field";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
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

it.each([
  ["en-US", "Country calling code China +86"],
  ["ja-JP", "国・地域の国番号 中華人民共和国 +86"],
])("inherits the country calling code label in %s", (locale, label) => {
  const html = renderToStaticMarkup(
    <UiLocaleProvider locale={locale}>
      <PhoneInput defaultCountry="CN" onValueChange={() => {}} value={null} />
    </UiLocaleProvider>,
  );

  expect(html).toContain(`aria-label="${label}"`);
});
