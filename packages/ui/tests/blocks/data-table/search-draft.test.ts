import { reconcileSearchDraft, type SearchDraftState } from "@workspace/ui/blocks/data-table";
import { describe, expect, it } from "vitest";

describe("reconcileSearchDraft", () => {
  it("preserves newer keystrokes when a previously emitted value echoes back via externalValue", () => {
    // Initial externalValue="", debounce emitted "a", user already typed "ab" before URL echoed "a".
    const state: SearchDraftState = {
      base: "",
      value: "ab",
      emitted: "a",
      externalResets: 0,
    };

    const next = reconcileSearchDraft(state, "a");
    expect(next).toEqual({
      base: "a",
      value: "ab",
      emitted: null,
      externalResets: 0,
    });
  });

  it("resets draft and increments externalResets when externalValue changes unexpectedly", () => {
    const state: SearchDraftState = {
      base: "ab",
      value: "abc",
      emitted: null,
      externalResets: 0,
    };

    const next = reconcileSearchDraft(state, "");
    expect(next).toEqual({
      base: "",
      value: "",
      emitted: null,
      externalResets: 1,
    });
  });
});
