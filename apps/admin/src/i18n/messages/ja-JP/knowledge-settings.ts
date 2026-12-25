export default {
  group: "ナレッジベース",
  fields: {
    agentKnowledgeChunkStrategy: {
      label: "分割方法",
      description:
        "見出しや表の文脈を保持する構造別の分割か、文字数で区切る固定長の分割を選択します。",
      options: {
        structure: "構造別",
        fixed: "固定長",
      },
    },
    agentKnowledgeChunkSize: {
      label: "チャンクの文字数",
      description: "各チャンクの長さを 32～4096 文字で指定します。",
    },
    agentKnowledgeChunkOverlap: {
      label: "重複文字数",
      description: "隣接するチャンクの重複はチャンクの文字数の半分までです。",
    },
    agentKnowledgeParentMaxChars: {
      label: "ナレッジセクションの最大文字数",
      description: "一致したチャンクを含むセクションの長さを 400～8000 文字で指定します。",
    },
    agentKnowledgeRetrievalTopK: {
      label: "取得件数（Top-K）",
      description:
        "単一のナレッジベースと複数の検索結果を統合した場合の上限を 1～20 件で指定します。検索テストの初期値にもなります。",
    },
    agentKnowledgeMinScorePercent: {
      label: "最低類似度（%）",
      description: "ベクトル類似度がこの割合を下回るチャンクを除外します。0 で無効になります。",
    },
    agentKnowledgeRerankMinScorePercent: {
      label: "再ランキングの最低スコア（%）",
      description: "再ランキングが有効な場合、この割合を下回る結果を除外します。",
    },
    agentKnowledgeExcerptMaxChars: {
      label: "抜粋の最大文字数",
      description: "検索結果 1 件あたりにモデルへ渡す文字数の上限を 100～8000 文字で指定します。",
    },
  },
};
