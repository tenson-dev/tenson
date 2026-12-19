import type { ApiComponents } from "@workspace/api-client";
import { z } from "zod";

import type { AgentModel } from "./model-catalog";

type Body = ApiComponents["schemas"]["AgentModelDebugBody"];
type Chat = Extract<Body, { type: "chat" }>;
type Image = Extract<Body, { type: "vision" }>["image"];
type Audio = Extract<Body, { type: "asr" }>["audio"];

const audioTypes = z.enum([
  "audio/wav",
  "audio/mpeg",
  "audio/mp4",
  "audio/webm",
] satisfies Audio["mime"][]);
const imageTypes = z.enum(["image/png", "image/jpeg", "image/webp"] satisfies Image["mime"][]);

export const initialInput = {
  input: "",
  mode: "text" as "text" | "image" | "similarity",
  documents: "",
  systemPrompt: "",
  temperature: 0.7 as number | null,
  topP: 1 as number | null,
  maxTokens: 1024 as number | null,
  effort: "default" as NonNullable<Chat["reasoningEffort"]> | "default",
  file: null as File | null,
};

export function testInput(type: AgentModel["type"], value: typeof initialInput, ark: boolean) {
  const similarity = type === "embedding" && value.mode === "similarity";
  const imageOnly = type === "embedding" && value.mode === "image";
  const needsFile = type === "vision" || type === "asr" || imageOnly;
  const showFile = needsFile || (ark && similarity);
  const needsDocuments = similarity || type === "rerank";
  const documents = needsDocuments
    ? value.documents
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    : [];
  const tooMany = documents.length > 10 || documents.some((line) => line.length > 16000);
  const file = showFile ? value.file : null;
  const formats = type === "asr" ? audioTypes : imageTypes;
  const fileError =
    !!file && (!file.size || file.size > 1024 * 1024 || !formats.safeParse(file.type).success);
  const needsText = type !== "asr" && !imageOnly && type !== "vision";
  const input = value.input.trim();
  const needsCandidates = needsDocuments && !file;
  const blocked =
    tooMany ||
    fileError ||
    (needsFile && !file) ||
    (needsText && !input) ||
    (needsCandidates && !documents.length) ||
    (type === "chat" && (!value.maxTokens || !Number.isInteger(value.maxTokens)));
  async function build(): Promise<Body> {
    switch (type) {
      case "chat":
        return {
          type,
          input,
          systemPrompt: value.systemPrompt.trim() || undefined,
          maxTokens: value.maxTokens!,
          temperature: value.temperature ?? undefined,
          topP: value.topP ?? undefined,
          reasoningEffort: value.effort === "default" ? undefined : value.effort,
        };
      case "rerank":
        return { type, input, documents };
      case "asr":
        return { type, audio: { mime: audioTypes.parse(file!.type), data: await encode(file!) } };
      case "vision":
        return {
          type,
          input,
          image: { mime: imageTypes.parse(file!.type), data: await encode(file!) },
        };
      case "embedding":
        return {
          type,
          input: imageOnly ? undefined : input,
          documents: documents.length ? documents : undefined,
          image: file ? { mime: imageTypes.parse(file.type), data: await encode(file) } : undefined,
        };
    }
  }
  return {
    build,
    blocked,
    similarity,
    needsDocuments,
    needsCandidates,
    needsText,
    imageOnly,
    documents,
    tooMany,
    needsFile,
    showFile,
    file,
    fileError,
    formats,
  };
}

function encode(file: File) {
  const reader = new FileReader();
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  reader.onload = () => resolve((reader.result as string).split(",")[1]!);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
  return promise;
}
