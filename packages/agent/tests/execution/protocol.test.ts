import { describe, expect, it, vi } from "vitest";

import { ThreadBusyError } from "../../src/server/execution/delivery";
import {
  ChatRejected,
  deriveThreadTitle,
  mapKnownRuntimeError,
  ThreadAccessError,
  toRuntimeErrorResponse,
} from "../../src/server/execution/protocol";
import { isBlockingWriteInterrupt, readRunTag } from "../../src/server/execution/retry-boundary";
import { ResumeError } from "../../src/server/interrupts/resume-guard";

describe("protocol error mapping and thread titles", () => {
  it("maps known runtime errors to their exact HTTP status and payload", async () => {
    const busy = mapKnownRuntimeError(new ThreadBusyError());
    expect(busy?.status).toBe(409);
    expect(await busy?.json()).toEqual({ reasonCode: "THREAD_BUSY" });

    expect(mapKnownRuntimeError(new ThreadAccessError())?.status).toBe(403);
    expect(mapKnownRuntimeError(new ResumeError(409))?.status).toBe(409);

    const rejected = mapKnownRuntimeError(
      new ChatRejected(403, { reasonCode: "SKILL_UNAVAILABLE" }),
    );
    expect(rejected?.status).toBe(403);
    expect(await rejected?.json()).toEqual({ reasonCode: "SKILL_UNAVAILABLE" });

    const uniqueConflict = mapKnownRuntimeError(
      Object.assign(new Error("duplicate"), { cause: { code: "23505" } }),
    );
    expect(uniqueConflict?.status).toBe(409);
  });

  it("redacts driver errors during submission while reporting unexpected errors as 503", () => {
    const onError = vi.fn();
    const raw = new Error("SQL detail with secret filename");
    const response = toRuntimeErrorResponse(raw, { redactError: true, onError });
    expect(response.status).toBe(503);
    expect(onError).toHaveBeenCalledOnce();
    const reported = onError.mock.calls[0]?.[0];
    expect(reported).toBeInstanceOf(Error);
    expect(reported instanceof Error ? reported.message : "").toBe(
      "Conversation submission failed",
    );
  });

  it("derives concise redacted thread titles from the first non-empty line", () => {
    expect(deriveThreadTitle("\n   \n  Hello   world  \nsecond line")).toBe("Hello world");
    expect(deriveThreadTitle("   ")).toBeUndefined();
    const long = "a".repeat(50);
    expect(deriveThreadTitle(long)).toBe(`${"a".repeat(40)}…`);
  });
});

describe("retry-boundary helpers", () => {
  it("extracts TanStack run tag safely from message metadata", () => {
    expect(readRunTag({ metadata: { tanstack: { run: { id: "run-42" } } } })).toBe("run-42");
    expect(readRunTag({ metadata: { tanstack: { run: { id: "" } } } })).toBeUndefined();
    expect(readRunTag({})).toBeUndefined();
  });

  it("treats pending and non-rejected resolved tool approvals as blocking write boundaries", () => {
    expect(
      isBlockingWriteInterrupt({ kind: "tool-approval", status: "pending", decision: null }),
    ).toBe(true);
    expect(
      isBlockingWriteInterrupt({ kind: "tool-approval", status: "resolved", decision: "approved" }),
    ).toBe(true);
    expect(
      isBlockingWriteInterrupt({ kind: "tool-approval", status: "resolved", decision: "rejected" }),
    ).toBe(false);
    expect(isBlockingWriteInterrupt({ kind: "generic", status: "pending", decision: null })).toBe(
      false,
    );
  });
});
