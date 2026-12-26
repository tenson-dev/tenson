import type { DataScope } from "../../data-scope";
import { type AuditActionModuleValue, PERMISSIONS, type PermissionCode } from "../../permissions";
import validation from "./validation/ja-JP";

export default {
  permissions: {
    [PERMISSIONS.SYSTEM]: "システム管理",
    [PERMISSIONS.SYSTEM_DEPT_LIST]: "部門管理",
    [PERMISSIONS.SYSTEM_DEPT_CREATE]: "部門を追加",
    [PERMISSIONS.SYSTEM_DEPT_UPDATE]: "部門を編集",
    [PERMISSIONS.SYSTEM_DEPT_DELETE]: "部門を削除",
    [PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE]: "アクセス診断",
    [PERMISSIONS.SYSTEM_ROLE_LIST]: "ロール管理",
    [PERMISSIONS.SYSTEM_ROLE_CREATE]: "ロールを追加",
    [PERMISSIONS.SYSTEM_ROLE_UPDATE]: "ロールを編集",
    [PERMISSIONS.SYSTEM_ROLE_DELETE]: "ロールを削除",
    [PERMISSIONS.SYSTEM_USER_LIST]: "ユーザー管理",
    [PERMISSIONS.SYSTEM_USER_CREATE]: "ユーザーを追加",
    [PERMISSIONS.SYSTEM_USER_UPDATE]: "ユーザーを編集",
    [PERMISSIONS.SYSTEM_USER_DELETE]: "ユーザーを削除",
    [PERMISSIONS.SYSTEM_USER_RESET_PASSWORD]: "パスワードをリセット",
    [PERMISSIONS.SYSTEM_USER_MANAGE_API_KEYS]: "サービスアカウントの API キーを管理",
    [PERMISSIONS.SYSTEM_USER_RESET_MFA]: "多要素認証をリセット",
    [PERMISSIONS.SYSTEM_USER_IMPERSONATE]: "ユーザーの代理ログイン",
    [PERMISSIONS.SYSTEM_USER_VIEW_PHONE]: "電話番号を表示",
    [PERMISSIONS.SYSTEM_USER_EXPORT]: "ユーザーをエクスポート",
    [PERMISSIONS.SYSTEM_USER_IMPORT]: "ユーザーをインポート",
    [PERMISSIONS.SYSTEM_DICT_LIST]: "データ辞書",
    [PERMISSIONS.SYSTEM_DICT_CREATE]: "辞書を追加",
    [PERMISSIONS.SYSTEM_DICT_UPDATE]: "辞書を編集",
    [PERMISSIONS.SYSTEM_DICT_DELETE]: "辞書を削除",
    [PERMISSIONS.SYSTEM_DICT_REFRESH]: "辞書キャッシュを更新",
    [PERMISSIONS.SYSTEM_CONFIG_LIST]: "システムパラメーター",
    [PERMISSIONS.SYSTEM_CONFIG_CREATE]: "パラメーターを追加",
    [PERMISSIONS.SYSTEM_CONFIG_UPDATE]: "パラメーターを編集",
    [PERMISSIONS.SYSTEM_CONFIG_DELETE]: "パラメーターを削除",
    [PERMISSIONS.SYSTEM_SETTING_READ]: "システム設定",
    [PERMISSIONS.SYSTEM_SETTING_UPDATE]: "システム設定を更新",
    [PERMISSIONS.SYSTEM_NOTICE_LIST]: "お知らせ",
    [PERMISSIONS.SYSTEM_NOTICE_CREATE]: "お知らせを追加",
    [PERMISSIONS.SYSTEM_NOTICE_UPDATE]: "お知らせを編集",
    [PERMISSIONS.SYSTEM_NOTICE_DELETE]: "お知らせを削除",
    [PERMISSIONS.SYSTEM_NOTICE_PUBLISH]: "お知らせの公開と取り下げ",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ]: "添付ファイルのサンプルレコードを表示",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE]: "添付ファイルのサンプルレコードを作成",
    [PERMISSIONS.SYSTEM_FILE_LIST]: "ファイル管理",
    [PERMISSIONS.SYSTEM_FILE_UPLOAD]: "管理対象ファイルをアップロード",
    [PERMISSIONS.SYSTEM_FILE_DOWNLOAD]: "管理対象ファイルをダウンロード",
    [PERMISSIONS.SYSTEM_FILE_DELETE]: "単独でアップロードしたファイルを削除",
    [PERMISSIONS.SYSTEM_WEBHOOK_LIST]: "Webhook 購読",
    [PERMISSIONS.SYSTEM_WEBHOOK_CREATE]: "Webhook を追加",
    [PERMISSIONS.SYSTEM_WEBHOOK_UPDATE]: "Webhook の編集とシークレット更新",
    [PERMISSIONS.SYSTEM_WEBHOOK_DELETE]: "Webhook を削除",
    [PERMISSIONS.SYSTEM_WEBHOOK_TEST]: "テストイベントを送信",
    [PERMISSIONS.SYSTEM_WEBHOOK_REPLAY]: "配信ログを再送",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE]: "添付ファイルのサンプルレコードを編集",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE]: "添付ファイルのサンプルレコードを削除",
    [PERMISSIONS.AGENT]: "AI エージェント",
    [PERMISSIONS.AGENT_CODE_EXECUTE]: "サンドボックスでコードを実行",
    [PERMISSIONS.AGENT_CHAT]: "チャット",
    [PERMISSIONS.AGENT_MODEL_LIST]: "モデル管理",
    [PERMISSIONS.AGENT_MODEL_CREATE]: "モデルを追加",
    [PERMISSIONS.AGENT_MODEL_UPDATE]: "モデルと接続を編集",
    [PERMISSIONS.AGENT_MODEL_DELETE]: "モデルを削除",
    [PERMISSIONS.AGENT_MODEL_PULL]: "Ollama モデルをダウンロード",
    [PERMISSIONS.AGENT_MODEL_TEST]: "モデルと接続をテスト",
    [PERMISSIONS.AGENT_KNOWLEDGE_LIST]: "ナレッジベース",
    [PERMISSIONS.AGENT_KNOWLEDGE_CREATE]: "ナレッジベースを作成",
    [PERMISSIONS.AGENT_KNOWLEDGE_UPDATE]: "ナレッジベースを更新",
    [PERMISSIONS.AGENT_KNOWLEDGE_DELETE]: "ナレッジベースを削除",
    [PERMISSIONS.AGENT_DEFINITION_LIST]: "エージェント",
    [PERMISSIONS.AGENT_DEFINITION_CREATE]: "エージェントを作成",
    [PERMISSIONS.AGENT_DEFINITION_UPDATE]: "エージェントを更新",
    [PERMISSIONS.AGENT_DEFINITION_DELETE]: "エージェントを削除",
    [PERMISSIONS.AGENT_SKILL_LIST]: "スキル",
    [PERMISSIONS.AGENT_SKILL_CREATE]: "スキルを追加",
    [PERMISSIONS.AGENT_SKILL_UPDATE]: "スキルを編集",
    [PERMISSIONS.AGENT_SKILL_DELETE]: "スキルを削除",
    [PERMISSIONS.AGENT_MCP_LIST]: "MCP サーバー",
    [PERMISSIONS.AGENT_MCP_CREATE]: "MCP ツールソースを追加",
    [PERMISSIONS.AGENT_MCP_UPDATE]: "MCP ツールソースを編集",
    [PERMISSIONS.AGENT_MCP_DELETE]: "MCP ツールソースを削除",
    [PERMISSIONS.AGENT_MCP_TEST]: "MCP ツールソースをテスト",
    [PERMISSIONS.AGENT_AUTOMATION_LIST]: "自動化",
    [PERMISSIONS.AGENT_AUTOMATION_CREATE]: "自動化を作成",
    [PERMISSIONS.AGENT_AUTOMATION_UPDATE]: "自動化を編集",
    [PERMISSIONS.AGENT_AUTOMATION_DELETE]: "自動化を削除",
    [PERMISSIONS.AGENT_AUTOMATION_RUN]: "自動化を実行",
    [PERMISSIONS.AGENT_RUN_LIST]: "実行と承認",
    [PERMISSIONS.AGENT_RUN_EXPORT]: "実行証跡のエクスポート",
    [PERMISSIONS.AGENT_SETTING_READ]: "エージェント設定",
    [PERMISSIONS.AGENT_SETTING_UPDATE]: "エージェント設定を更新",
    [PERMISSIONS.AGENT_EVALUATION_LIST]: "評価データセットの閲覧",
    [PERMISSIONS.AGENT_EVALUATION_CREATE]: "評価データセットの作成",
    [PERMISSIONS.AGENT_EVALUATION_UPDATE]: "評価データセットの編集",
    [PERMISSIONS.AGENT_EVALUATION_DELETE]: "評価データセットの削除",
    [PERMISSIONS.AGENT_EVALUATION_RUN]: "回帰評価の実行",
    [PERMISSIONS.AGENT_METERING_LIST]: "使用量と上限",
    [PERMISSIONS.AGENT_METERING_CREATE]: "AI 上限を追加",
    [PERMISSIONS.AGENT_METERING_UPDATE]: "AI 上限を編集",
    [PERMISSIONS.AGENT_METERING_DELETE]: "AI 上限を削除",
    [PERMISSIONS.LOG]: "ログ管理",
    [PERMISSIONS.LOG_AUDIT_LIST]: "監査ログ",
    [PERMISSIONS.LOG_AUDIT_EXPORT]: "監査ログをエクスポート",
    [PERMISSIONS.LOG_LOGIN_LIST]: "ログインログ",
    [PERMISSIONS.LOG_LOGIN_EXPORT]: "ログインログをエクスポート",
    [PERMISSIONS.MONITOR]: "システム監視",
    [PERMISSIONS.MONITOR_ONLINE_LIST]: "オンラインユーザー",
    [PERMISSIONS.MONITOR_ONLINE_REVOKE]: "セッションを終了",
    [PERMISSIONS.MONITOR_CACHE_LIST]: "キャッシュ監視",
    [PERMISSIONS.MONITOR_CACHE_DELETE]: "キャッシュを削除",
    [PERMISSIONS.MONITOR_SERVER_VIEW]: "サーバー監視",
    [PERMISSIONS.MONITOR_JOB_LIST]: "定期ジョブ",
    [PERMISSIONS.MONITOR_JOB_CREATE]: "定期ジョブを追加",
    [PERMISSIONS.MONITOR_JOB_UPDATE]: "定期ジョブの編集と有効化・停止",
    [PERMISSIONS.MONITOR_JOB_DELETE]: "定期ジョブを削除",
    [PERMISSIONS.MONITOR_JOB_RUN]: "定期ジョブを今すぐ実行",
    [PERMISSIONS.MONITOR_JOB_LOG_LIST]: "ジョブログ",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW]: "システム診断",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT]: "診断スナップショットのエクスポート",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT]: "ストレージ検査の開始",
    [PERMISSIONS.MONITOR_QUEUE_LIST]: "キュー監視",
    [PERMISSIONS.MONITOR_QUEUE_OPERATE]: "ジョブの再試行とキューの一時停止・再開",
  } satisfies Record<PermissionCode, string>,
  auditModules: {
    "me:": "プロフィールと設定",
    "system:user:": "ユーザー管理",
    "system:role:": "ロール管理",
    "system:dept:": "部門管理",
    "system:dict:": "データ辞書",
    "system:config:": "システムパラメーター",
    "system:setting:": "システム設定",
    "system:notice:": "お知らせ",
    "example:attachment:": "添付ファイルのサンプル",
    "system:file:": "ファイルストレージ",
    "system:webhook:": "Webhook",
    "agent:": "AI エージェント",
    "system:export:": "エクスポート",
    "system:session:": "セッション切り替え",
    "monitor:online:": "オンラインユーザー",
    "monitor:cache:": "キャッシュ監視",
    "monitor:job:": "定期ジョブ",
    "monitor:diagnostics:": "システム診断",
    "monitor:queue:": "キュー監視",
  } satisfies Record<AuditActionModuleValue, string>,
  cronPresets: {
    "* * * * *": { label: "毎分", description: "毎分 0 秒に実行" },
    "*/5 * * * *": { label: "5 分ごと", description: "5 分間隔で実行" },
    "*/15 * * * *": { label: "15 分ごと", description: "15 分間隔で実行" },
    "0 * * * *": { label: "毎時 0 分", description: "毎時 0 分に実行" },
    "0 2 * * *": { label: "毎日 02:00", description: "毎日 02:00 にメンテナンスを実行" },
    "30 3 * * *": { label: "毎日 03:30", description: "毎日 03:30 にクリーンアップを実行" },
    "0 4 * * 1": { label: "毎週月曜 04:00", description: "毎週月曜日 04:00 に実行" },
    "0 0 1 * *": { label: "毎月 1 日 00:00", description: "毎月 1 日の 00:00 に実行" },
  },
  dataScopes: {
    ALL: "すべてのデータ",
    CUSTOM: "指定した部門",
    DEPT: "自部門のみ",
    DEPT_AND_CHILD: "自部門と下位部門",
    SELF: "自分のデータのみ",
  } satisfies Record<DataScope, string>,
  sessionRevocation: {
    forced: "管理者が現在のセッションを終了しました。もう一度ログインしてください。",
    forcedAll:
      "管理者がすべてのアクティブなセッションを終了しました。もう一度ログインしてください。",
    ownDevice:
      "アカウントのセキュリティ設定から、この端末がログアウトされました。もう一度ログインしてください。",
    passwordChanged:
      "パスワードが変更され、この端末はログアウトしました。もう一度ログインしてください。",
    passwordReset: "パスワードがリセットされました。新しいパスワードでログインしてください。",
    mfaReset: "管理者が多要素認証をリセットし、ログアウトしました。もう一度ログインしてください。",
    banned: "管理者がアカウントを無効にし、現在のセッションを終了しました。",
    bannedWithReason: "管理者がアカウントを無効にし、現在のセッションを終了しました（{reason}）。",
    deleted: "管理者がアカウントを削除し、現在のセッションを終了しました。",
    operatorRevoked:
      "管理者が代理ログインの操作者をログアウトさせたため、現在のセッションは終了しました。",
  },
  settings: {
    groups: {
      general: "基本設定",
      branding: "ブランド外観",
      security: "セキュリティ",
      retention: "データ保持",
      webhook: "Webhook ヘルスアラート",
      limits: "エクスポート・容量上限",
      agent: "会話・実行ポリシー",
      agentMemory: "パーソナルメモリ",
      agentMedia: "添付・音声入力の上限",
      agentGovernance: "自動化・評価ガバナンス",
    },
    fields: {
      logoUrl: {
        label: "サイトロゴ",
        description:
          "ログイン画面とダッシュボードに表示します。HTTPS の画像 URL またはサイト内パスを入力してください。",
      },
      faviconUrl: {
        label: "ブラウザータブのアイコン",
        description:
          "HTTPS の画像 URL またはサイト内パスを入力してください。空欄の場合は既定のアイコンを使用します。",
      },
      loginSubtitle: {
        label: "ログイン画面の副見出し",
        description: "ログインの見出しの下に表示します。空欄の場合は既定の文言を使用します。",
      },
      loginBackgroundUrl: {
        label: "ログイン画面の背景画像",
        description:
          "HTTPS の画像 URL またはサイト内パスを入力してください。空欄の場合は既定の背景を使用します。",
      },
      footerCopyright: {
        label: "フッターの著作権表示",
        description: "ログイン画面とダッシュボードのフッターに表示します。",
      },
      primaryColor: {
        label: "テーマのメインカラー",
        description: "主要ボタン、選択中のナビゲーション、フォーカス表示に適用します。",
        options: { default: "既定", blue: "青", emerald: "エメラルド" },
      },
      radiusPreset: {
        label: "角の丸み",
        description: "コントロール、パネル、ダイアログの角の丸みを調整します。",
        options: { default: "既定", compact: "控えめ", rounded: "丸め" },
      },
      exportRetentionDays: {
        label: "エクスポートファイルの保持日数",
        description:
          "非同期エクスポートファイルをオブジェクトストレージに保存する日数です。1～365 の整数を入力してください。",
      },
      alertWindowMinutes: {
        label: "集計期間（分）",
        description: "この期間内に完了したテスト以外の配信を集計します。",
      },
      alertFailureRateThreshold: {
        label: "失敗率のしきい値（%）",
        description: "デッドレターの割合がこの値を超えた場合に通知します。",
      },
      alertMinDeliveries: {
        label: "最小配信数",
        description: "期間内の配信数がこの値に達するとアラートを判定します。",
      },
      alertCooldownMinutes: {
        label: "通知間隔（分）",
        description: "同じ購読に対する通知の最小間隔です。",
      },
      exportMaxRows: {
        label: "1 回のエクスポート最大行数",
        description:
          "1 回の同期・非同期エクスポートで許可される最大行数です。0 を指定すると無制限になります。",
      },
      storageMaxBytes: {
        label: "管理対象ファイルストレージ上限（バイト）",
        description:
          "管理対象ファイル全体で占有できる最大容量です。0 を指定すると無制限になります。",
      },
      allowSessionModelOverride: {
        label: "会話単位のモデル・推論強度の切り替えを許可",
        description:
          "有効にすると、ユーザーはワークスペースと AI アシスタントで有効な対話モデルと対応する推論強度を一時的に切り替えられます。",
      },
      agentChatEnabled: {
        label: "対話サービスを有効にする",
        description:
          "無効にすると新規対話リクエストは利用不可になりますが、管理画面でのモデルや設定の編集は継続できます。",
      },
      agentStopAfterWrite: {
        label: "書き込みツール実行後にターンを終了",
        description:
          "有効にすると、承認済みの書き込みツールを実行した直後に現在のターンを終了し、追加の自動実行を防ぎます。",
      },
      agentRunDeadlineSeconds: {
        label: "1 回の実行タイムアウト（秒）",
        description: "1 ターンの最大実行時間です（30～1800 秒）。超過すると実行を中断します。",
      },
      agentApprovalTimeoutMinutes: {
        label: "対話承認の有効期限（分）",
        description:
          "対話中の書き込み承認リクエストが期限切れになるまでの時間です（5～10080 分）。",
      },
      agentApprovalNotifyDelaySeconds: {
        label: "オンライン承認の通知遅延（秒）",
        description:
          "対話中に承認待ちが発生してからオフライン通知を送るまでの待機秒数です（0～300 秒）。",
      },
      agentMaxVisibleSkills: {
        label: "1 ターンあたりの公開スキル上限",
        description: "1 回の対話でモデルに提示する利用可能スキルの最大件数です（1～50）。",
      },
      agentToolCacheTtlSeconds: {
        label: "読み取り専用ツールのキャッシュ期間（秒）",
        description:
          "同一ユーザー・同一引数の読み取り結果を保持する秒数です（0～300）。0 で無効になります。",
      },
      agentDefaultContextWindow: {
        label: "未登録モデルの既定コンテキスト長",
        description:
          "コンテキスト長が未設定で内蔵カタログにもないモデルに適用する既定トークン上限です（4096～1048576）。",
      },
      agentCompactionTriggerPercent: {
        label: "コンテキスト圧縮の開始割合（%）",
        description:
          "履歴の推定トークン数が利用可能コンテキストのこの割合に達すると要約圧縮を実行します（50～95）。",
      },
      agentCompactionTimeoutSeconds: {
        label: "コンテキスト要約のタイムアウト（秒）",
        description:
          "履歴要約の生成待機上限です（5～120 秒）。超過時は古いターンから切り捨てます。",
      },
      agentMemoryRecallTopK: {
        label: "1 ターンあたりの記憶リコール件数",
        description: "1 回の対話でコンテキストへ注入するパーソナルメモリの最大件数です（1～20）。",
      },
      agentMemoryMinScorePercent: {
        label: "記憶リコールの最低スコア（%）",
        description: "メモリをリコールするための総合関連度スコアの下限です（0～95）。",
      },
      agentMemoryRecencyHalfLifeDays: {
        label: "記憶の鮮度半減期（日）",
        description: "メモリの鮮度スコアが半分に減衰するまでの日数です（1～365）。",
      },
      agentMemoryMaxExtractPerTurn: {
        label: "1 ターンあたりの最大記憶抽出件数",
        description: "1 件のユーザーメッセージから抽出する記憶項目の上限です（1～10）。",
      },
      agentMemoryMaxItemsPerOwner: {
        label: "ユーザーあたりの記憶保持上限",
        description:
          "1 ユーザー範囲で保持できるメモリの最大件数です（0～2000）。超過時は重要度が低く古い項目から削除され、0 で無制限になります。",
      },
      agentAttachmentMaxFiles: {
        label: "1 メッセージあたりの最大添付ファイル数",
        description: "1 件の対話メッセージに添付できるファイル数の上限です（1～10）。",
      },
      agentAttachmentMaxPdfPages: {
        label: "PDF 最大ページ数上限",
        description: "対話添付として解析を許可する PDF の最大ページ数です（1～1000）。",
      },
      agentAttachmentMaxAudioSeconds: {
        label: "音声添付の最大再生時間（秒）",
        description: "対話の音声添付ファイルで許可される最大時間です（30～3600 秒）。",
      },
      agentAttachmentInlineCharacters: {
        label: "ドキュメントのインライン文字数上限",
        description:
          "モデルコンテキストへ直接展開するドキュメント文字数の上限です（2000～64000）。超過時はオンデマンド読み取りに切り替わります。",
      },
      agentAttachmentReadTurnCharacters: {
        label: "1 ターンあたりの添付読み取り文字数上限",
        description:
          "1 ターン中に添付読み取りツールで取得できる合計文字数の上限です（4000～64000）。",
      },
      agentDictationMaxSizeMb: {
        label: "音声入力ファイルの最大サイズ（MiB）",
        description: "音声入力でアップロードできる音声ファイルの最大サイズです（1～20 MiB）。",
      },
      agentDictationMaxDurationSeconds: {
        label: "音声入力の最大録音時間（秒）",
        description: "1 回の音声入力で許可される最大録音時間です（10～600 秒）。",
      },
      agentAutomationMaxPerUser: {
        label: "ユーザーあたりの自動化タスク上限",
        description: "1 人のユーザーが作成できる個人自動化ルールの最大数です（1～500）。",
      },
      agentAutomationMaxConsecutiveFailures: {
        label: "連続失敗による自動一時停止回数",
        description:
          "連続失敗がこの回数に達すると自動化を自動で一時停止し、所有者へ通知します（1～50）。",
      },
      agentAutomationDefaultTimeoutSeconds: {
        label: "自動化の既定実行タイムアウト（秒）",
        description: "新規自動化タスク作成時の既定タイムアウトです（10～1800 秒）。",
      },
      agentAutomationDefaultApprovalTimeoutMinutes: {
        label: "自動化の既定承認タイムアウト（分）",
        description: "新規自動化タスク作成時の既定承認有効期限です（1～10080 分）。",
      },
      agentEvaluationJudgeTimeoutSeconds: {
        label: "自動評価のタイムアウト（秒）",
        description: "評価モデルによる 1 件の採点待機上限です（5～120 秒）。",
      },
      agentEvaluationJudgeMaxChars: {
        label: "評価入出力の切り捨て文字数",
        description: "評価モデルへ渡す質問と回答それぞれの最大文字数です（512～16384）。",
      },
      agentEvaluationPassThresholdPercent: {
        label: "自動評価の合格しきい値（%）",
        description: "自動評価で合格と判定する最低スコア割合です（1～100）。",
      },
      agentEvaluationExtraCriteria: {
        label: "追加の評価基準",
        description:
          "関連性評価に追記する業務基準（最大 2000 文字）です。システム内蔵の安全ルールは上書きしません。",
      },
      agentMeteringEnforcementMode: {
        label: "AI 計量・クォータ実行モード",
        description:
          "クォータ制限と使用量記録の動作を制御します。「強制」は超過時に拒否、「監視のみ」は記録のみ行い、「無効」は計量を停止します。",
        options: {
          off: "無効",
          observe: "監視のみ",
          enforce: "強制",
        },
      },
      auditRetentionDays: {
        label: "監査ログの保持日数",
        description:
          "0～3650 の整数を入力してください。0 を指定すると監査ログを無期限に保持します。",
      },
      loginRetentionDays: {
        label: "ログインログの保持日数",
        description:
          "0～3650 の整数を入力してください。0 を指定するとログインログを無期限に保持します。",
      },
      jobRetentionDays: {
        label: "ジョブログの保持日数",
        description:
          "0～3650 の整数を入力してください。0 を指定するとジョブログを無期限に保持します。",
      },
      agentRunsRetentionDays: {
        label: "エージェント実行履歴の保持日数",
        description:
          "終了済みエージェント実行と承認履歴の保持日数です（0～3650）。0 で無期限保持、実行中の履歴は削除されません。",
      },
      agentEvaluationsRetentionDays: {
        label: "エージェント評価履歴の保持日数",
        description:
          "品質評価およびフィードバック記録の保持日数です（0～3650）。0 で無期限保持します。",
      },
      agentArchivedThreadsRetentionDays: {
        label: "アーカイブ済み会話の保持日数",
        description:
          "実行中タスクのないアーカイブ済みスレッドの保持日数です（0～3650）。0 で無期限保持、通常スレッドは対象外です。",
      },
      logColdArchiveEnabled: {
        label: "削除前のログコールドアーカイブ",
        description:
          "有効にすると、期限切れの監査ログとログインログを削除する前に圧縮してプライベートオブジェクトストレージへ保存します。",
      },
      logColdArchivePrefix: {
        label: "ログアーカイブのプレフィックス",
        description:
          "オブジェクトストレージにログアーカイブを保存するプレフィックス（例：archives/logs）。",
      },
      passwordRequireUppercase: {
        label: "大文字を必須にする",
        description: "新しいパスワードに大文字を 1 文字以上含めます。",
      },
      passwordRequireLowercase: {
        label: "小文字を必須にする",
        description: "新しいパスワードに小文字を 1 文字以上含めます。",
      },
      passwordRequireSymbol: {
        label: "記号を必須にする",
        description: "新しいパスワードに句読点または記号を 1 文字以上含めます。",
      },
      passwordHistory: {
        label: "再利用できないパスワード数",
        description:
          "現在のパスワードを含む直近のパスワードを再利用できません。0 で無効になります。",
      },
      passwordExpiryDays: {
        label: "パスワードの有効日数",
        description: "期限切れのパスワードは、利用を続ける前に変更が必要です。0 で無効になります。",
      },
      mfaPolicy: {
        label: "多要素認証ポリシー",
        description:
          "オフでは多要素認証を利用できません。任意ではユーザーが自分で登録します。必須の場合、未登録のユーザーはログイン後に登録またはログアウトのみ行えます。",
        options: {
          off: "オフ",
          optional: "任意",
          required_all: "全員必須",
          required_roles: "ロール別に必須",
        },
      },
      mfaRequiredRoles: {
        label: "多要素認証を必須にするロール",
        description:
          "ポリシーが「ロール別に必須」のときに適用されます。ロールコードをカンマ区切りで入力してください。",
      },
      passwordMinLength: {
        label: "ユーザーパスワードの最小文字数",
        description:
          "ユーザーの作成・インポート、パスワードの変更・再設定に必要な最小文字数です。8～64 の整数を入力してください。",
      },
      defaultLocale: {
        label: "既定の言語",
        description:
          "個人設定も対応するブラウザー言語もない場合に使用します。バックグラウンドジョブのアラートにも適用されます。",
        options: { "zh-CN": "簡体字中国語", "en-US": "英語 (米国)", "ja-JP": "日本語" },
      },
      defaultTimezone: {
        label: "既定のタイムゾーン",
        description:
          "タイムゾーン未設定時の初回表示と、バックグラウンドジョブのアラートの時刻に適用されます。IANA タイムゾーン名で検索できます。",
      },
      siteName: {
        label: "サイト名",
        description:
          "ログイン画面、ナビゲーション、ブラウザーのタイトル、パスワード再設定メールに表示されます。1〜60文字で入力してください。",
      },
    },
  },
  validation,
};
