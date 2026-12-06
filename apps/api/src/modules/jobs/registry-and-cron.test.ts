import { describe, expect, it } from "vitest";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import { computeNextRunAt, previewNextRuns, validateCronExpression } from "./cron";
import {
  BUILTIN_JOB_HANDLER_KEYS,
  createBuiltinJobHandlerRegistry,
  createJobHandlerRegistry,
  defineJobHandler,
} from "./registry";

describe("Scheduled Job Cron expression utilities", () => {
  it("validates 5-field and 6-field Cron expressions and rejects malformed strings", () => {
    expect(validateCronExpression("  */5 * * * *  ")).toEqual({
      valid: true,
      normalized: "*/5 * * * *",
    });
    expect(validateCronExpression("0 30 2 * * *")).toEqual({
      valid: true,
      normalized: "0 30 2 * * *",
    });

    expect(validateCronExpression("").valid).toBe(false);
    expect(validateCronExpression("* * *").valid).toBe(false);
    expect(validateCronExpression("60 * * * *").valid).toBe(false);
    expect(validateCronExpression("not a cron expression").valid).toBe(false);
    expect(validateCronExpression("0 0 0 0 0 0 0").valid).toBe(false);
  });

  it("computes deterministic next trigger times from a fixed anchor date", () => {
    const anchor = new Date("2026-06-01T00:00:00.000Z");
    const next = computeNextRunAt("*/15 * * * *", anchor);
    expect(next.toISOString()).toBe("2026-06-01T00:15:00.000Z");

    const runs = previewNextRuns("0 2 * * *", 3, anchor);
    expect(runs).toEqual([
      "2026-06-01T02:00:00.000Z",
      "2026-06-02T02:00:00.000Z",
      "2026-06-03T02:00:00.000Z",
    ]);
  });

  it("throws DomainError.badRequest when computing next runs for an invalid Cron expression", () => {
    expect(() => computeNextRunAt("invalid-cron")).toThrow(DomainError);
    expect(() => previewNextRuns("99 * * * *", 3)).toThrow(DomainError);
  });
});

describe("Scheduled Job allowlisted handler registry", () => {
  it("registers builtin handlers and rejects duplicate or unregistered handler keys", () => {
    const registry = createBuiltinJobHandlerRegistry();
    const descriptors = registry.listDescriptors();
    const keys = descriptors.map((item) => item.handlerKey);

    expect(keys).toContain(BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK);
    expect(keys).toContain(BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS);
    expect(registry.has("shell.exec")).toBe(false);
    expect(registry.get("shell.exec")).toBeUndefined();

    expect(() => registry.validatePayload("shell.exec", {})).toThrow(DomainError);

    expect(() =>
      registry.register({
        handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
        name: "重复处理器",
        description: "duplicate",
        payloadSchema: z.object({}),
        defaultPayload: {},
        payloadHint: "{}",
        execute: async () => ({ summary: "noop" }),
      }),
    ).toThrow(/already registered/i);
  });

  it("validates handler payloads with Zod v4 schemas and applies defaults", () => {
    const registry = createJobHandlerRegistry([
      defineJobHandler({
        handlerKey: "demo.sync",
        name: "示例同步",
        description: "同步示例",
        payloadSchema: z.object({
          batchSize: z.number().int().min(1).max(500).default(100),
          dryRun: z.boolean().default(false),
        }),
        defaultPayload: { batchSize: 100, dryRun: false },
        payloadHint: '{"batchSize": 100, "dryRun": false}',
        execute: async () => ({ summary: "ok" }),
      }),
    ]);

    expect(registry.validatePayload("demo.sync", null)).toEqual({
      batchSize: 100,
      dryRun: false,
    });
    expect(registry.validatePayload("demo.sync", { batchSize: 250 })).toEqual({
      batchSize: 250,
      dryRun: false,
    });
    expect(() => registry.validatePayload("demo.sync", { batchSize: 9999 })).toThrow(DomainError);
    expect(() => registry.validatePayload("demo.sync", "raw-string")).toThrow(DomainError);
  });
});
