import type { SettingsReader } from "../../settings/reader";

export const KNOWLEDGE_CHUNKING_DEFAULTS = {
  chunkStrategy: "structure" as const,
  chunkSize: 512,
  chunkOverlap: 64,
  parentMaxChars: 2000,
};

export const KNOWLEDGE_RETRIEVAL_DEFAULTS = {
  retrievalTopK: 5,
  minScore: undefined as number | undefined,
  rerankMinScore: 0.05,
  excerptMaxChars: 2000,
};

export async function chunkSettings(_settings?: SettingsReader) {
  return { ...KNOWLEDGE_CHUNKING_DEFAULTS };
}

export async function retrievalDefaults(_settings?: SettingsReader) {
  return {
    retrievalTopK: KNOWLEDGE_RETRIEVAL_DEFAULTS.retrievalTopK,
    minScore: KNOWLEDGE_RETRIEVAL_DEFAULTS.minScore,
  };
}
