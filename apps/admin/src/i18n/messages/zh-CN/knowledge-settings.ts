export default {
  group: "知识库",
  fields: {
    agentKnowledgeChunkStrategy: {
      label: "切片策略",
      description: "按结构切片会保留标题和表格上下文。固定长度切片按字符数拆分。",
      options: {
        structure: "按结构",
        fixed: "固定长度",
      },
    },
    agentKnowledgeChunkSize: {
      label: "切片字符数",
      description: "每个知识切片的长度，范围 32–4096 个字符。",
    },
    agentKnowledgeChunkOverlap: {
      label: "重叠字符数",
      description: "相邻切片的重叠长度不能超过切片字符数的一半。",
    },
    agentKnowledgeParentMaxChars: {
      label: "知识章节最大字符数",
      description: "命中切片时返回其所在章节的上下文，范围 400–8000 个字符。",
    },
    agentKnowledgeRetrievalTopK: {
      label: "召回条数（Top-K）",
      description: "设置单库检索和跨库合并结果的条数上限（1–20）。召回测试默认使用此值。",
    },
    agentKnowledgeMinScorePercent: {
      label: "最低相似度（%）",
      description: "过滤向量相似度低于此百分比的切片。设为 0 时不过滤。",
    },
    agentKnowledgeRerankMinScorePercent: {
      label: "最低重排分数（%）",
      description: "启用重排模型后，过滤重排分数低于此百分比的结果。",
    },
    agentKnowledgeExcerptMaxChars: {
      label: "每条摘录最大字符数",
      description: "每条检索结果传给模型的文本长度上限，范围 100–8000 个字符。",
    },
  },
};
