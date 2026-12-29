export const KNOWLEDGE_CHUNKING_DEFAULTS = {
  chunkStrategy: "structure",
  chunkSize: 512,
  chunkOverlap: 64,
  parentMaxChars: 2000,
} as const;

export const KNOWLEDGE_RETRIEVAL_DEFAULTS = {
  retrievalTopK: 5,
  minScore: undefined as number | undefined,
  rerankMinScore: 0.05,
  excerptMaxChars: 2000,
} as const;
