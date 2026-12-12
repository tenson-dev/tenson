import { describe, expect, it } from "vitest";

import {
  computePeakMemoryRatio,
  detectPreviewFormat,
  resolveHitRateTone,
  resolveRedisTypeBadgeVariant,
  resolveTtlTone,
} from "@/components/monitor/cache-monitor-helpers";

describe("cache-monitor-helpers", () => {
  it("classifies hit rate tones by threshold", () => {
    expect(resolveHitRateTone(null)).toBe("unknown");
    expect(resolveHitRateTone(undefined)).toBe("unknown");
    expect(resolveHitRateTone(Number.NaN)).toBe("unknown");
    expect(resolveHitRateTone(95.2)).toBe("healthy");
    expect(resolveHitRateTone(80)).toBe("healthy");
    expect(resolveHitRateTone(62.05)).toBe("moderate");
    expect(resolveHitRateTone(50)).toBe("moderate");
    expect(resolveHitRateTone(49.9)).toBe("low");
    expect(resolveHitRateTone(0)).toBe("low");
  });

  it("maps Redis data types to semantic badge variants", () => {
    expect(resolveRedisTypeBadgeVariant("string")).toBe("info");
    expect(resolveRedisTypeBadgeVariant("HASH")).toBe("default");
    expect(resolveRedisTypeBadgeVariant("list")).toBe("success");
    expect(resolveRedisTypeBadgeVariant("set")).toBe("warning");
    expect(resolveRedisTypeBadgeVariant("zset")).toBe("warning");
    expect(resolveRedisTypeBadgeVariant("unknown")).toBe("secondary");
  });

  it("classifies TTL tones for persistent, expired, expiring soon, and normal keys", () => {
    expect(resolveTtlTone(-1)).toBe("persistent");
    expect(resolveTtlTone(-2)).toBe("expired");
    expect(resolveTtlTone(0)).toBe("expiring");
    expect(resolveTtlTone(60)).toBe("expiring");
    expect(resolveTtlTone(61)).toBe("normal");
    expect(resolveTtlTone(3600)).toBe("normal");
  });

  it("clamps memory-to-peak ratios to 0..100", () => {
    expect(computePeakMemoryRatio(50, 100)).toBe(50);
    expect(computePeakMemoryRatio(150, 100)).toBe(100);
    expect(computePeakMemoryRatio(-10, 100)).toBe(0);
    expect(computePeakMemoryRatio(50, 0)).toBe(0);
  });

  it("detects JSON vs plain text previews", () => {
    expect(detectPreviewFormat('{"role":"admin"}')).toBe("json");
    expect(detectPreviewFormat("  [1, 2, 3]\n")).toBe("json");
    expect(detectPreviewFormat("{not valid json}")).toBe("text");
    expect(detectPreviewFormat("plain-string")).toBe("text");
  });
});
