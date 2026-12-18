import type { MemoryModels } from "../server/memory/models";

export { chat, toServerSentEventsResponse, type StreamChunk } from "@tanstack/ai";
export { fakeText, type FakeResponseStep } from "@tanstack/ai/testing";

export const fakeMemoryModels: MemoryModels = () => ({
  async embed() {
    return [1, 0];
  },
  async decide() {
    return { action: "ADD", targets: [] };
  },
  async extract(text) {
    return [{ kind: "preference", text, importance: 1 }];
  },
});
