import { describe, expect, it } from "vitest";

import { mapKnownRuntimeError, parseChatInbound } from "../../src/server/execution/protocol";

const modelId = "11111111-1111-4111-8111-111111111111";

function envelope(forwardedProps?: unknown, resume?: unknown[]) {
  return {
    threadId: "thread-1",
    runId: "run-1",
    tools: [],
    context: [],
    messages: [{ id: "m-1", role: "user", content: "Hello" }],
    ...(resume ? { resume } : {}),
    ...(forwardedProps !== undefined ? { forwardedProps } : {}),
  };
}

describe("parseChatInbound model override validation", () => {
  it("accepts valid modelId and reasoningEffort inside forwardedProps", () => {
    expect(parseChatInbound(envelope({ modelId })).modelOverride).toEqual({ modelId });
    expect(parseChatInbound(envelope({ reasoningEffort: "high" })).modelOverride).toEqual({
      reasoningEffort: "high",
    });
    expect(parseChatInbound(envelope({ modelId, reasoningEffort: null })).modelOverride).toEqual({
      modelId,
      reasoningEffort: null,
    });
    expect(parseChatInbound(envelope({})).modelOverride).toBeUndefined();
    expect(parseChatInbound(envelope()).modelOverride).toBeUndefined();
  });

  it("rejects invalid modelId, invalid reasoningEffort, or unknown props with 400", () => {
    for (const bad of [
      { modelId: "not-a-uuid" },
      { modelId: 123 },
      { reasoningEffort: "ultra" },
      { reasoningEffort: "" },
      { modelId, api: "responses" },
      { modelId, provider: "openai" },
    ]) {
      let caught: unknown;
      try {
        parseChatInbound(envelope(bad));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(mapKnownRuntimeError(caught)?.status).toBe(400);
    }
  });

  it("rejects model override on resume requests with 400", () => {
    for (const props of [{ modelId }, { reasoningEffort: "low" }]) {
      let caught: unknown;
      try {
        parseChatInbound(envelope(props, [{ id: "int-1" }]));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(mapKnownRuntimeError(caught)?.status).toBe(400);
    }
  });
});
