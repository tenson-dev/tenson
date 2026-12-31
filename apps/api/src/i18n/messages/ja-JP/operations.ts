export default {
  chatFileRestriction: {
    PROBE_PENDING: "確認後に選択できます",
    PROBE_FAILED: "確認できませんでした。もう一度お試しください",
    NO_TEXT_LAYER: "PDF から文字を抽出できず、現在のモデルではページを読み取れません",
    PAGE_LIMIT: "PDF が 500 ページを超えています",
    CHARACTER_LIMIT: "PDF の文字数が上限を超えています",
    INVALID_DOCUMENT: "PDF が破損しているか、パスワードで保護されているか、形式が正しくありません",
    PIXEL_LIMIT: "画像が 4,000 万画素を超えています",
    INVALID_MEDIA: "音声または動画ファイルが破損しているか、形式が異なります。",
    NO_AUDIO_TRACK: "読み取れる音声トラックがありません。",
    DURATION_LIMIT: "音声と動画は 10 分以内にしてください。",
    TRANSCRIPTION_UNAVAILABLE: "文字起こしモデルが未設定のため、音声や動画は送信できません。",
    INVALID_IMAGE: "画像が壊れているか形式が正しくありません",
    MODEL_UNSUPPORTED: "現在のモデルはこのファイルを読み取れません",
    SCAN_PENDING: "ファイルをスキャン中です",
    UNSUPPORTED_FORMAT: "このチャットではこのファイル形式は使えません",
    SIZE_LIMIT: "このチャットのファイルサイズの上限を超えています",
  },
  knowledge: { name: "ナレッジベース", document: "ドキュメント" },
  attachmentExample: { name: "添付ファイルのサンプル", body: "本文", supplements: "補足資料" },
  runReport: {
    title: "実行証跡",
    count: "実行 {count} 件",
    auth: "認可スナップショット",
    tools: "ツール呼び出し",
    cached: "キャッシュヒット",
    sources: "ナレッジベースの引用",
    masked: "[REDACTED] この抜粋を表示する権限がありません。",
    approvals: "人による承認",
    diff: "引数の差分（− 元の値、+ 編集後）",
  },
  agentThreadExport: {
    untitled: "無題の会話",
    exportedAt: "エクスポート日時",
    updatedAt: "最終更新",
    timeZone: "タイムゾーン",
    empty: "_エクスポート可能な会話内容はありません。_",
    roleUser: "ユーザー",
    roleAssistant: "アシスタント",
    attachmentsHeading: "添付ファイル：",
    attachmentUnavailable: "添付ファイルは利用できないかアクセス権がありません",
    sourcesHeading: "参照元・出力：",
    exportSummary: "エクスポートファイル：{fileName}（{totalRows} 行）",
    sourceDocument: "文書参照：ファイル #{fileIndex}（{positions}）",
    sourceDocumentStatus: "文書参照：ファイル #{fileIndex}（{status}）",
    sourceSheet: "シート #{sheet}",
  },
  domainEvents: {
    agent: {
      definition: {
        published: {
          label: "エージェント定義を公開",
          description: "新しいバージョンが有効になりました。",
        },
        rolled_back: {
          label: "エージェント定義をロールバック",
          description: "過去の設定を新しいバージョンとして公開しました。",
        },
      },
    },
    groups: {
      agent: "エージェント",
      user: "ユーザー",
      role: "ロール",
      department: "部門",
      notice: "お知らせ",
    },
    user: {
      created: {
        label: "ユーザー作成",
        description: "ユーザーまたはサービスアカウントが作成されました。",
      },
      updated: { label: "ユーザー更新", description: "ユーザー情報が変更されました。" },
      status_changed: {
        label: "ユーザー状態変更",
        description: "ユーザーが有効または無効になりました。",
      },
      deleted: { label: "ユーザー削除", description: "ユーザーが削除されました。" },
    },
    role: {
      created: { label: "ロール作成", description: "新しいロールが追加されました。" },
      updated: { label: "ロール更新", description: "ロールの設定が変更されました。" },
      deleted: { label: "ロール削除", description: "ロールが削除されました。" },
    },
    department: {
      created: { label: "部門作成", description: "組織に部門が追加されました。" },
      updated: { label: "部門更新", description: "部門情報または親部門が変更されました。" },
      deleted: { label: "部門削除", description: "組織から部門が削除されました。" },
    },
    notice: {
      published: { label: "お知らせ公開", description: "管理者がお知らせを公開しました。" },
    },
  },
  securityCritical: {
    title: "重要なセキュリティ通知",
    description: "アカウントの安全性やコンプライアンスに関わる緊急のお知らせです。",
  },
  notificationDeliveryErrors: {
    transportRejected: "通知チャネルがメッセージを受け付けませんでした。",
    outcomeUnknown: "送信が中断され、配信結果は不明です。",
    preparationFailed: "通知の送信準備に失敗しました。",
  },
  notificationChannels: { email: "メール", inApp: "アプリ内通知" },
  jobFailureAlert: {
    title: "スケジュールジョブの失敗",
    description: "スケジュールジョブの失敗が確定したときに通知します。",
  },
  exportResult: {
    failedLabel: "エクスポート失敗",
    failedTitle: "「{fileName}」のエクスポートに失敗しました",
    failedBody: "「自分のエクスポート履歴」で失敗の原因を確認してください。",
    title: "エクスポート結果",
    description: "エクスポートが完了または失敗したときに通知します。",
    completedLabel: "エクスポート完了",
    completedTitle: "「{fileName}」のエクスポートが完了しました",
    completedBody:
      "有効期限が切れる前に「自分のエクスポート履歴」からファイルをダウンロードしてください。",
  },
  webhookAlert: {
    description: "送信 Webhook の配信失敗率が設定したしきい値を超えました。",
    title: "Webhook ヘルスアラート",
    body: "購読「{name}」で直近 {minutes} 分間に完了した {total} 件のうち {failed} 件がデッドレターになり、失敗率が {threshold}% を超えました。",
  },
  cacheNamespaces: {
    notificationCooldown: {
      label: "通知のクールダウン",
      description: "トピックと重複排除キーごとに重複通知を制限します。",
    },
    agent: { label: "会話", description: "保護された会話ロックと生成中の応答。" },
    metering: {
      label: "使用量の上限",
      description: "保護された使用量カウンターとリクエスト期間。",
    },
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
    storageInspection: {
      label: "ストレージ検査ロック",
      description: "共有バケットの同時検査を防止します（読み取り専用）。",
    },
    jobLock: {
      label: "定期ジョブ排他ロック",
      description: "定期ジョブの重複実行を防ぐ分散ロックです。読み取り専用で保護されています。",
    },
    serverNodes: {
      label: "サーバーノードのハートビート",
      description: "API と Worker の監視情報（読み取り専用、内容はマスク）",
    },
    mcpOAuthState: { label: "MCP 認可", description: "確認待ちの個人用 MCP 認可リクエスト" },
    ssoState: { label: "SSO リクエスト", description: "処理待ちのシングルサインオン要求" },
    sseReplay: {
      label: "リアルタイムイベント再送バッファ",
      description:
        "Last-Event-ID 再接続用の有界イベントバッファです。読み取り専用で保護され、機密情報はマスクされます。",
    },
  },
  automationResult: {
    failed: "自動化の実行失敗",
    paused: "自動化の自動停止",
    failedTitle: "「{name}」の実行に失敗しました",
    pausedTitle: "「{name}」が自動停止しました",
    title: "エージェントの自動化",
    description:
      "完了報告は各ルールの配信設定に従います。失敗と自動停止は常にアプリ内で通知します。",
    completed: "自動化が完了しました",
  },
  approvalOutcome: {
    title: "承認結果",
    description: "申請が承認、却下、または期限切れになったときに通知します。",
    approved: "承認されました",
    rejected: "却下されました",
    expired: "承認期限が切れました",
    body: "承認履歴で結果を確認できます。",
  },
  approvalPending: {
    title: "承認待ちの通知",
    description: "承認が必要な操作があるときに通知します。",
  },
  automations: {
    agentEmailUnavailable: "メールが未設定のため、要約を送信できませんでした",
    agentEmailFailed: "メール配信に失敗しました",

    agentQuota: "AI の利用上限に達しました",
    approvalTitle: "承認待ち · {tool}",
    approvalBody:
      "エージェントが「{tool}」の実行承認を求めています。{time} までに確認してください。",
    accessLost: "ユーザーの権限またはエージェントが無効のため、自動化を一時停止しました。",
    failureLimit: "5 回連続で失敗したため、自動化を一時停止しました。",
    agentFailed: "エージェントの実行に失敗しました",
    agentCompleted: "実行が完了しました",
  },
  jobLogs: {
    expiredApprovals: "期限切れの申請を {count} 件取り消しました。",
    usageRollup: "使用量を {count} 件集計しました",
    timedOut: "定期ジョブがタイムアウトしました（{milliseconds} ms を超過）",
    staleRecovered:
      "ワーカー異常終了により滞留した実行中ジョブログを自動的に失敗として回収しました",
    exportCleanup: {
      preview:
        "[dryRun] エクスポートのクリーンアップ試行が完了しました（保持期間 {days} 日、設定元={source}）。期限切れのエクスポートジョブ {scannedExportJobCount} 件、確認したファイル {scannedFileCount} 件、スキップ {skippedFileCount} 件、クリーンアップ対象 {eligibleFileCount} 件。",
      completed:
        "期限切れのエクスポートジョブと一時ファイルのクリーンアップ結果（保持期間 {days} 日、設定元={source}）。ジョブ {scannedExportJobCount} 件とファイル {scannedFileCount} 件を確認し、オブジェクト {deletedObjectCount} 件を削除しました。ジョブ {updatedExportJobCount} 件を期限切れにし、ファイル {updatedFileCount} 件をクリーンアップ済みにしました。スキップ {skippedFileCount} 件、削除失敗 {failedFileCount} 件。",
      timeoutProgress:
        "タイムアウトまでに確定した進捗：ジョブ {scannedExportJobCount} 件とファイル {scannedFileCount} 件を確認、オブジェクト {deletedObjectCount} 件を削除、ジョブ {updatedExportJobCount} 件を期限切れに更新、ファイル {updatedFileCount} 件をクリーンアップ済みに更新。スキップ {skippedFileCount} 件、削除失敗 {failedFileCount} 件。処理中の操作は後から完了する場合があります。",
    },
    logCleanup: {
      audit: "監査ログ",
      login: "ログインログ",
      job: "ジョブログ",
      notification: "個人通知",
      delivery: "通知配信記録",
      unknownRetention: "保持期間未確定",
      pending: "未処理",
      processing: "処理中",
      skipped: "スキップ",
      processed: "処理済み",
      keepForever: "無期限で保持",
      invalidRetention: "システム設定 {key} が無効です（設定元=config）",
      retention: "保持期間 {days} 日（設定元={source}）",
      tableSummary: "{label}：{policy}、確認 {scanned} 件、削除 {deleted} 件、{outcome}",
      tableSummaryArchived:
        "{label}：{policy}、確認 {scanned} 件、アーカイブ {archived} 件（{files} ファイル）、削除 {deleted} 件、{outcome}",
      archiveStorageUnconfigured:
        "コールドアーカイブが有効ですがオブジェクトストレージが未構成のため、データ消失防止のため削除を中止しました。",
      truncated: "テーブルごとの削除上限に達しました（truncated: true）",
      tableFailed: "処理に失敗しました：{error}",
      timeoutProgress:
        "タイムアウトまでに確定した進捗です。実行中のデータベース操作は後から完了する場合があります。",
      failed: "ログのクリーンアップに失敗しました",
      completed: "ログのクリーンアップが完了しました",
    },
    authCleanup: {
      completed: "期限切れの認証レコードのクリーンアップが完了しました。",
      timeoutProgress:
        "タイムアウト前に確認できた進捗です。実行中のデータベース処理は完了する場合があります。",
      sessions: "セッション",
      resetTokens: "パスワードリセットトークン",
      mfaChallenges: "MFA チャレンジ",
      pending: "{label}：クリーンアップ待ち {count} 件",
      deleted: "{label}：削除 {count} 件",
    },
    agentHistoryCleanup:
      "AI 履歴データのクリーンアップが完了しました：実行記録 {runs} 件、評価記録 {evaluations} 件、アーカイブ済み会話 {threads} 件を削除しました。",
    agentHistoryCleanupDryRun:
      "[dryRun] AI 履歴データのクリーンアップ試行：実行記録 {runs} 件、評価記録 {evaluations} 件、アーカイブ済み会話 {threads} 件が対象です。",
  },
  jobHandlers: {
    usageRollup: {
      name: "使用量の日次集計",
      description: "新たな使用量を UTC の日付別に集計します。",
      payloadHint: "パラメーターは不要です。",
    },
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
        "保持期間を過ぎた監査ログ、ログインログ、個人通知と、終了済みのジョブログおよび通知配信記録をバッチで削除します。",
      payloadHint:
        "dryRun を true にすると試行できます。auditRetentionDays、loginRetentionDays、jobRetentionDays、batchSize、maxDeletePerTable は省略できます。",
    },
    cleanupExpiredApprovals: {
      name: "期限切れの承認申請を取り消す",
      description: "期限切れの書き込み申請を取り消し、保留中の実行を停止して監査ログに記録します。",
      payloadHint: "パラメーターは不要です。",
    },
    cleanupExpiredAuthRecords: {
      name: "期限切れ認証レコードのクリーンアップ",
      description: "期限切れのセッションとパスワード再設定トークンをバッチで削除します。",
      payloadHint:
        "dryRun を true にすると削除対象の件数を確認できます。batchSize と maxDeletePerTable は省略できます。",
    },
    cleanupExpiredAgentHistory: {
      name: "期限切れ AI 履歴データのクリーンアップ",
      description:
        "保持期間を過ぎた終了済みエージェント実行記録、評価記録、アーカイブ済み会話をバッチで削除します。",
      payloadHint:
        "dryRun を true にすると対象件数を確認できます。runsRetentionDays、evaluationsRetentionDays、archivedThreadsRetentionDays、batchSize、maxDeletePerTable は省略できます。",
    },
  },
};
