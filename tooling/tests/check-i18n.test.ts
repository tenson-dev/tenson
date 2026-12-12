import { describe, expect, it } from "vitest";

import { checkCatalogs } from "../check-i18n";

describe("Locale catalog consistency", () => {
  it("accepts language-specific plural options with the same ICU arguments", () => {
    expect(
      checkCatalogs("sample", {
        "zh-CN": { section: { count: "{count, plural, other {<value>{name} #</value>}}" } },
        "en-US": {
          section: {
            count: "{count, plural, one {<value>{name} #</value>} other {<value>{name} #</value>}}",
          },
        },
        "ja-JP": { section: { count: "{count, plural, other {<value>{name} #</value>}}" } },
      }),
    ).toEqual([]);
  });

  it("rejects missing, extra, empty, malformed, and incompatible messages", () => {
    expect(
      checkCatalogs("sample", {
        "zh-CN": { a: "{name}", b: "乙", c: "丙" },
        "en-US": { a: "{other}", d: "", c: "  " },
        "ja-JP": { a: "{name", b: "乙", c: "丙" },
      }),
    ).toEqual([
      'sample/en-US: missing key "b"',
      'sample/en-US/a: ICU arguments ["other"] differ from ["name"]',
      "sample/en-US/d: unexpected key",
      "sample/en-US/d: empty translation",
      "sample/en-US/c: empty translation",
      expect.stringContaining("sample/ja-JP/a: invalid ICU message"),
    ]);
  });
});
