export default {
  title: "可観測性",
  description:
    "外部トレース・評価コレクター（Phoenix / Langfuse）を設定します。保存すると再起動なしで即時反映されます。未保存の間はデプロイ時の既定設定が使用されます。",
  envFallbackNotice:
    "現在はデプロイ時の既定設定（{collectors}）が使用されています。以下を保存すると管理画面の設定に切り替わります。",
  phoenixTitle: "Arize Phoenix",
  phoenixDescription:
    "エージェントのトレースを収集し、実行詳細からトレースリンクを開けるようにします。",
  phoenixEnabled: "Phoenix を有効化",
  phoenixEndpoint: "コレクター URL",
  phoenixApiKey: "API キー",
  langfuseTitle: "Langfuse",
  langfuseDescription: "エージェントのトレースと評価スコアを収集します。",
  langfuseEnabled: "Langfuse を有効化",
  langfuseBaseUrl: "ベース URL",
  langfusePublicKey: "公開キー（Public Key）",
  langfuseSecretKey: "シークレットキー（Secret Key）",
  keepKey:
    "空欄のままにすると保存済みのキーを保持します。変更する場合は新しい値を入力してください。",
  clearKey: "保存済みのキーを削除",
  changeKey: "URL を変更する場合はキーを変更または削除してください。",
  saved: "可観測性の設定を保存して反映しました。",
  saveFailed: "可観測性の設定を保存できませんでした。",
};
