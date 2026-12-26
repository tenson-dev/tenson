import type { DebugBody } from "../debug/schema";
import { invokeModel } from "../debug/service";
import type { AgentModelConnectionBody } from "../schema";
import { isModelTypeSupported } from "./catalog";

type ProbeInput = AgentModelConnectionBody & { type: string; supportsVision?: boolean };

// A solid red 128×128 PNG keeps vision checks independent of external image hosts.
const image =
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAACAAQMAAAD58POIAAAAA1BMVEX/AAAZ4gk3AAAAGUlEQVR4nGNgGAWjYBSMglEwCkbBKKAvAAAIgAABVbZk+AAAAABJRU5ErkJggg==";

// The WAV contains a second of 16 kHz mono PCM silence. An empty transcript is a valid result.
const silence = Buffer.concat([
  Buffer.from("UklGRiR9AABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQB9AAA=", "base64"),
  Buffer.alloc(32_000),
]);

function sample(type: string, supportsVision?: boolean): DebugBody {
  switch (type) {
    case "llm":
      return supportsVision
        ? {
            type,
            input: "Name the color in one word.",
            image: { mime: "image/png", data: image },
            maxTokens: 64,
          }
        : { type, input: "Reply OK.", maxTokens: 64 };
    case "embedding":
      return { type, input: "test" };
    case "rerank":
      return { type, input: "fruit", documents: ["apple", "chair"] };
    case "asr":
      return { type, audio: { mime: "audio/wav", data: silence.toString("base64") } };
    default:
      throw new Error("Unsupported model type");
  }
}

export async function probeModel(
  input: ProbeInput,
  allowedHosts: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  if (!isModelTypeSupported(input.provider, input.type, input.name)) {
    throw new Error("Unsupported model type");
  }
  if (input.type !== "llm" && input.supportsVision) {
    throw new Error("Unsupported model type");
  }
  try {
    await invokeModel(
      input,
      sample(input.type, input.supportsVision),
      allowedHosts,
      signal,
      "probe",
    );
  } catch {
    // Provider exceptions may contain credentials or upstream response text.
    throw new Error("Model probe failed");
  }
}
