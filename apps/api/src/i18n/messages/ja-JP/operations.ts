export default {
  cacheNamespaces: {
    authz: {
      label: "権限スナップショット",
      description: "権限コードとデータ範囲のスナップショットのキャッシュです。",
    },
    dict: {
      label: "データ辞書",
      description: "有効な辞書項目を辞書コードごとにキャッシュします。",
    },
    config: {
      label: "システム設定",
      description: "実行時のシステム設定をキャッシュします。機密性の高い値はマスクされます。",
    },
    rateLimit: {
      label: "API レート制限",
      description: "API のレート制限区分ごとの固定ウィンドウカウンターです。",
    },
    idempotency: {
      label: "冪等性",
      description:
        "書き込み時の Idempotency-Key ロックと応答スナップショットです。機密性の高い項目はマスクされます。",
    },
    bull: {
      label: "ジョブスケジュールキュー",
      description:
        "スケジュールジョブとバックグラウンドジョブのキューメタデータです。読み取り専用で保護されています。",
    },
  },
  jobLogs: {
    timedOut: "定期ジョブがタイムアウトしました（{milliseconds} ms を超過）",
    authCleanup: {
      completed: "期限切れの認証レコードのクリーンアップが完了しました。",
      timeoutProgress:
        "タイムアウト前に確認できた進捗です。実行中のデータベース処理は完了する場合があります。",
      sessions: "セッション",
      resetTokens: "パスワードリセットトークン",
      pending: "{label}：クリーンアップ待ち {count} 件",
      deleted: "{label}：削除 {count} 件",
    },
  },
  jobHandlers: {
    systemHealthCheck: {
      name: "システムヘルスチェック",
      description: "PostgreSQL と Redis の接続を確認し、ヘルスチェックの概要を返します。",
      payloadHint: "includeDatabase と includeRedis で確認する依存サービスを指定します。",
    },
    cleanupExpiredExports: {
      name: "期限切れエクスポートと一時ファイルをクリーンアップ",
      description:
        "期限切れのエクスポートファイル、インポートエラーレポート、未確認のアップロードを削除します。保持日数は sys.export.retentionDays または retentionDays で指定します。",
      payloadHint:
        "dryRun を true にすると試行できます。retentionDays を指定するとシステム設定が上書きされます。",
    },
    cleanupExpiredLogs: {
      name: "期限切れログのクリーンアップ",
      description:
        "保持期間を過ぎた操作監査ログ、ログインログ、終了済みジョブログをバッチで削除します。",
      payloadHint:
        "dryRun を true にすると試行できます。auditRetentionDays、loginRetentionDays、jobRetentionDays、batchSize、maxDeletePerTable は省略できます。",
    },
    cleanupExpiredAuthRecords: {
      name: "期限切れ認証レコードのクリーンアップ",
      description: "期限切れのセッションとパスワード再設定トークンをバッチで削除します。",
      payloadHint:
        "dryRun を true にすると削除対象の件数を確認できます。batchSize と maxDeletePerTable は省略できます。",
    },
  },
};
