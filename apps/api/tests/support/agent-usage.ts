import type { StreamChunk } from "@workspace/agent/testing";
import { createParser } from "eventsource-parser";

export function reportedTokenCounts(stream: string) {
  const usage: number[] = [];
  createParser({
    onEvent({ data }) {
      const chunk = JSON.parse(data) as StreamChunk;
      if (chunk.type !== "RUN_FINISHED" || !chunk.usage) return;
      const calls = Array.isArray(chunk.usage) ? chunk.usage : [chunk.usage];
      for (const { totalTokens } of calls) {
        if (totalTokens === undefined) throw new Error("Missing totalTokens in RUN_FINISHED");
        usage.push(totalTokens);
      }
    },
  }).feed(stream);
  return usage;
}
