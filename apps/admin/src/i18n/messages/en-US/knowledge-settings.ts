export default {
  group: "Knowledge Bases",
  fields: {
    agentKnowledgeChunkStrategy: {
      label: "Chunking strategy",
      description:
        "Split by structure to preserve heading and table context, or by a fixed character count.",
      options: {
        structure: "By structure",
        fixed: "Fixed size",
      },
    },
    agentKnowledgeChunkSize: {
      label: "Characters per chunk",
      description: "Set the length of each Knowledge Chunk to 32–4096 characters.",
    },
    agentKnowledgeChunkOverlap: {
      label: "Overlap in characters",
      description: "Adjacent chunks can overlap by up to half the chunk size.",
    },
    agentKnowledgeParentMaxChars: {
      label: "Maximum characters per Knowledge Section",
      description: "Set the context limit for a matching section to 400–8000 characters.",
    },
    agentKnowledgeRetrievalTopK: {
      label: "Retrieval limit (Top-K)",
      description:
        "Set a limit of 1–20 matches for both single and combined searches. Retrieval tests start with this limit.",
    },
    agentKnowledgeMinScorePercent: {
      label: "Minimum similarity (%)",
      description:
        "Filter out chunks below this vector similarity percentage. Set to 0 to disable filtering.",
    },
    agentKnowledgeRerankMinScorePercent: {
      label: "Minimum rerank score (%)",
      description: "When reranking is enabled, exclude results scoring below this percentage.",
    },
    agentKnowledgeExcerptMaxChars: {
      label: "Maximum excerpt characters",
      description: "Limit the text sent to the model per match to 100–8000 characters.",
    },
  },
};
