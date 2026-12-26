import { z } from "zod";

import { connectionBase, modelHeaders, modelRequest, type RemoteConnection } from "./connection";
import { isModelTypeSupported } from "./providers/catalog";

// Availability follows the same wire format that sends the request. A catalog
// entry alone cannot enable a provider with no transcription transport.
export function transcriptionProtocol(provider: string, name: string) {
  if (!isModelTypeSupported(provider, "asr", name)) return;
  switch (provider) {
    case "openrouter":
      return "input_audio";
    case "openai":
    case "zhipu":
    case "siliconflow":
    case "custom":
      return "multipart";
  }
}

const formats = {
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
};

export async function transcribeAudio(
  target: RemoteConnection & { name: string },
  { mime, data }: { mime: keyof typeof formats; data: string },
  hosts: readonly string[],
  signal?: AbortSignal,
) {
  const protocol = transcriptionProtocol(target.provider, target.name);
  if (!protocol) throw new Error("Unsupported transcription model");
  const url = connectionBase(target, hosts) + "/audio/transcriptions";
  const headers = modelHeaders(target);
  const format = formats[mime];
  let body: FormData | string;
  if (protocol === "input_audio") {
    headers.set("content-type", "application/json");
    body = JSON.stringify({ model: target.name, input_audio: { data, format } });
  } else {
    body = new FormData();
    body.set("model", target.name);
    body.set("file", new Blob([Buffer.from(data, "base64")], { type: mime }), `audio.${format}`);
  }
  const request = new Request(url, { method: "POST", headers, body });
  const response = await modelRequest(hosts, signal)(request, 1024 * 1024);
  const count = z.int().nonnegative().optional();
  return z
    .object({
      text: z.string(),
      // Some providers report duration only. Never convert seconds into tokens.
      usage: z
        .object({
          total_tokens: count,
          input_tokens: count,
          output_tokens: count,
          prompt_tokens: count,
          completion_tokens: count,
          cost: z.number().nonnegative().optional(),
        })
        .optional(),
    })
    .parse(response);
}

// Round the decimal amount before scaling. Multiplying 0.000123 by 1e6 in
// binary would otherwise bill 124 microdollars for exactly 123.
const microUsd = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  minimumFractionDigits: 6,
  maximumFractionDigits: 6,
  roundingMode: "ceil",
});

export function transcriptionTokenUsage(
  reported: Awaited<ReturnType<typeof transcribeAudio>>["usage"],
) {
  if (!reported) return;
  const input = reported.input_tokens ?? reported.prompt_tokens;
  const output = reported.output_tokens ?? reported.completion_tokens;
  const tokens =
    reported.total_tokens ??
    (input !== undefined && output !== undefined ? input + output : undefined);
  if (tokens === undefined && reported.cost === undefined) return;
  return {
    metricCode: "ai.tokens" as const,
    quantity: BigInt(tokens ?? 0),
    costMicroUsd: BigInt(microUsd.format(reported.cost ?? 0).replace(".", "")),
  };
}
