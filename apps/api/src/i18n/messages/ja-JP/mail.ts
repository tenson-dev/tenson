export default {
  notification: {
    severity: { info: "情報", warning: "警告", error: "エラー", critical: "重大" },
    open: "詳細を表示",
    preferences: "通知設定を管理",
  },
  resetSubject: "{siteName} のパスワード再設定",
  resetBody:
    "以下のリンクから新しいパスワードを設定してください。\n\n{url}\n\nリンクの有効期限は {expiresAt}（{timezone}）で、1 回のみ使用できます。再設定をリクエストしていない場合は、このメールを無視してください。",
  truncated: "\n...（省略。スタックの全文はジョブログを参照してください）",
  jobSubject: "【スケジュールジョブ失敗】{name}（#{id}）",
  jobIntro: "スケジュールジョブはすべての再試行後も失敗しました。以下の詳細を確認してください。",
  jobId: "- ジョブ：#{id}（{name} / グループ：{group}）",
  handler: "- ハンドラー：{key}",
  trigger: "- 実行方法：{trigger}",
  attempts: "- 試行回数：{made}/{max}",
  failureTime: "- 失敗日時：{time}（{timezone}）",
  logId: "- ログ ID：{id}",
  errorSummary: "エラー概要（機密情報は伏字）",
  stack: "スタック抜粋（機密情報は伏字）",
  manual: "手動",
  scheduled: "スケジュール",
};
