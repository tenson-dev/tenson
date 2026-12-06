import { CRON_PRESETS } from "@workspace/shared";
import { describe, expect, it } from "vitest";

import { formatJobPayloadForEditor, parseJobPayloadInput } from "./job-payload";

describe("Scheduled Job form payload & Cron preset helpers", () => {
  it("parses empty strings as null and valid JSON objects cleanly", () => {
    expect(parseJobPayloadInput("")).toEqual({ ok: true, value: null });
    expect(parseJobPayloadInput("   \n ")).toEqual({ ok: true, value: null });
    expect(parseJobPayloadInput('{"includeRedis": true, "retentionDays": 7}')).toEqual({
      ok: true,
      value: { includeRedis: true, retentionDays: 7 },
    });
  });

  it("rejects malformed JSON and non-object JSON values", () => {
    expect(parseJobPayloadInput("{bad json").ok).toBe(false);
    expect(parseJobPayloadInput("[1, 2, 3]").ok).toBe(false);
    expect(parseJobPayloadInput('"plain-string"').ok).toBe(false);
    expect(parseJobPayloadInput("42").ok).toBe(false);
    expect(parseJobPayloadInput("null").ok).toBe(false);
  });

  it("formats payloads deterministically and provides valid 5-field Cron presets", () => {
    expect(formatJobPayloadForEditor(null)).toBe("");
    expect(formatJobPayloadForEditor({ dryRun: false })).toBe('{\n  "dryRun": false\n}');
    expect(CRON_PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const preset of CRON_PRESETS) {
      expect(preset.expression.trim().split(/\s+/)).toHaveLength(5);
      expect(preset.label.length).toBeGreaterThan(0);
    }
  });
});
