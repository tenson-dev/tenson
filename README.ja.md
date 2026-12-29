<div align="center">
  <h1><img src="./apps/admin/public/tenson.svg" alt="Tenson" width="220" /></h1>
  <p><strong>企業向けの RBAC 管理画面と AI エージェント基盤を統合した、業種を問わず使える開発プラットフォーム</strong></p>
  <p>
    <a href="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml"><img src="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <a href="https://github.com/tenson-dev/tenson/releases"><img src="https://img.shields.io/github/v/release/tenson-dev/tenson?include_prereleases&amp;label=Release" alt="Release" /></a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24.10-339933?logo=node.js&amp;logoColor=white" alt="Node.js >= 24.10" />
    <img src="https://img.shields.io/badge/pnpm-11.25-F69220?logo=pnpm&amp;logoColor=white" alt="pnpm 11.25" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/PostgreSQL-17%20%2B%20pgvector-4169E1?logo=postgresql&amp;logoColor=white" alt="PostgreSQL 17 + pgvector" />
    <img src="https://img.shields.io/badge/OpenAPI-3.1-6BA539?logo=openapiinitiative&amp;logoColor=white" alt="OpenAPI 3.1" />
  </p>
  <p>
    <a href="https://tenson.dev/ja-JP/docs">公式サイト・ドキュメント</a> · <a href="#クイックスタート">クイックスタート</a> · <a href="#本番環境へのデプロイ">本番環境へのデプロイ</a> · <a href="https://github.com/tenson-dev/tenson/issues/54">ロードマップ</a> · <a href="./CHANGELOG.md">変更履歴</a>
  </p>
  <p><a href="./README.md">简体中文</a> · <a href="./README.en.md">English</a> · <strong>日本語</strong></p>
</div>

Tenson では、管理画面と AI エージェントに同じアクセス制御を適用します。エージェントがツールを呼び出すときも、利用者の権限とデータ範囲が適用されます。独自の業務モジュールを開発し、必要な操作だけをエージェントに公開できます。

## Copilot の操作デモ

![委託先ユーザーの無効化を申請し、承認後に監査ログへのリンクを表示する Copilot](./docs/assets/demo-copilot-hitl.gif)

Copilot は操作者のデータ範囲内で委託先ユーザーを特定し、リスクの高い操作に進む前に担当者の承認を待ち、承認後にユーザーを無効化してセッションを失効させ、承認 ID を監査ログに記録します。

|          ![無効化の理由を確認して変更を承認または却下できるエージェントのワークスペース](./docs/assets/showcase-agent-hitl.png)<br>**ワークスペースと人による承認**           |       ![部門ツリーと、所属部門・ロール・状態を示すユーザー一覧](./docs/assets/showcase-users-rbac.png)<br>**部門ツリーとユーザーのロール管理**       |
| :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------------: |
| ![過去 30 日間の部門別 AI 使用量の推移と、全体・部門・ユーザー・エージェント別の上限設定](./docs/assets/showcase-agent-metering.png)<br>**部門別の AI 使用量と 4 種類の上限** | ![行単位のデータ範囲 5 種類を表示したダークモードのロール一覧](./docs/assets/showcase-dark-governance.png)<br>**ロールとデータ範囲（ダークモード）** |

## 主な機能

### 組織管理と RBAC

- **部門ツリー** — PostgreSQL の `ltree` で上位部門や配下の部門を検索できます。部門を移動すると、配下のすべてのパスを同じトランザクションで更新します。
- **権限カタログ** — 管理画面の静的ルートガードと API の認可処理で、`PERMISSION_CATALOG` に定義した権限コードを共有します。
- **行単位のデータ範囲（Data Scope）** — ロールごとに「すべて」「指定部門」「自部門」「自部門とその配下」「自分が作成したレコードのみ」のいずれかを設定します。複数のロールを持つユーザーは、いずれかのロールで許可された範囲のデータを読み書きできます。

### 認証・セキュリティ・コンプライアンス

- **認証とセッション** — Cookie によるセッションを PostgreSQL で管理し、必要に応じてすぐにセッションを無効にできます。パスワードは Argon2id でハッシュ化し、代理ログイン時には実際の操作者を記録します。
- **多要素認証とシングルサインオン** — TOTP、WebAuthn のパスキー、使い切りのリカバリーコードに対応しています。企業の認証基盤とは OIDC で連携できます。
- **API キー** — ユーザーとサービスアカウントに、権限と有効期限を指定して API キーを発行できます。発行したキーはいつでも無効にできます。
- **データ保護** — 機密フィールドをレコードに紐づけて AES-256-GCM で暗号化し、ブラインドインデックスで完全一致検索を行います。いずれの鍵もローテーションできます。
- **監査とログ保管** — 監査ログとログインログは追記専用です。保存期間を過ぎたログは、削除前にコールドストレージへアーカイブできます。
- **API とイベント配信** — Redis で段階的なレート制限とリクエストの冪等性を管理します。送信 Webhook は HMAC-SHA256 署名、SSRF 対策の宛先検証、配信失敗時の再送に対応しています。

### AI エージェント基盤と使用量の計測

- **エージェント定義** — `/agent/definitions` でエージェントごとに指示、ツール、利用可能なロールを設定します。サブエージェントには利用者の権限内で読み取り専用の処理を委任でき、委任の深さと回数には上限があります。
- **ワークスペース** — `/agent/chat` でエージェントを切り替えられます。Copilot の会話はどの画面からでもサイドパネルを開いて続けられます。再接続時には保存済みの SSE イベントを再生し、長い会話ではコンテキストを圧縮できます。
- **マルチモーダル入力** — 文書の添付、視覚モデルによる画像や PDF の読み取り、音声・動画ファイルの文字起こし、メッセージの音声入力に対応しています。
- **モデル管理** — `/agent/models` でモデル接続と `llm`、`embedding`、`rerank`、`asr` の各モデルを管理します。ローカルの Ollama でモデルを検索・取得し、A/B テストで比較できます。用途別のモデル割り当てとフォールバックの順序は `/agent/settings` で設定します。
- **ナレッジベース** — `/agent/knowledge` では pgvector のベクトル検索と PostgreSQL の全文検索を組み合わせ、必要に応じて結果を再ランキングできます。検索対象は部門のデータ範囲とロールの両方で制限します。
- **エージェントスキルとコードサンドボックス** — `/agent/skills` で必要に応じて読み込む手順を管理します。スクリプトを隔離して実行する場合は、[サンドボックスゲートウェイ](./services/sandbox-gateway)をセルフホストできます。
- **MCP ツールソース** — `/agent/mcp` からリモートサーバーに接続できます。認証情報を暗号化して保存し、ユーザーごとの OAuth 2.1 認可、SSRF 対策のホスト許可リスト、管理者が承認したツールの許可リストに対応しています。
- **個人メモリと自動化** — 会話をまたいで保持する個人メモリの確認・削除や、`/agent/automations` での実行予約ができます。人の承認が必要な操作（HITL）は、通知センターで後から承認・却下できます。
- **実行履歴と評価** — `/agent/runs` で実行状況や承認履歴を確認し、Phoenix や Langfuse で処理を追跡できます。評価用データセットを使ってモデルやプロンプトをオフラインで比較できます。
- **AI 使用量の計測** — 計測機能は常に利用でき、既定ではリクエスト数、トークン数、モデルによる評価回数を記録します。`/agent/metering` で使用量を確認し、全体・部門・ユーザー・エージェントの 4 つの単位で上限を設定できます。
- **業務機能の拡張** — [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md) に沿って、独自のモジュールにツールやフォームを実装し、[`custom-tools.ts`](./apps/api/src/modules/agent/tools/custom-tools.ts) で宣言的に登録します。

### 管理画面・コンテンツ・開発環境

- **API 契約** — Hono の静的な OpenAPI 3.1 契約から React Query SDK を生成します。`/reference` では Scalar の対話型 API リファレンスを利用できます。
- **画面とコンテンツ** — 管理画面は TanStack Start、React 19、Tailwind CSS v4 で構築しています。`@tenson/ui` は shadcn/ui、`@ui-sdk/react`、Tiptap 3 を組み合わせ、テーブル、チャット、リッチテキストのお知らせに使うコンポーネントを提供します。
- **多言語対応とタイムゾーン** — 管理画面と API は `zh-CN`、`en-US`、`ja-JP` に対応しています。ユーザーのタイムゾーン設定を日時表示、日付の絞り込み、エクスポートに反映します。
- **ファイルと Excel** — ファイルは非公開の S3 バケットに保存し、添付参照でレコードに紐づけます。ClamAV によるスキャンも有効にできます。Excel のインポートでは書き込み前に全行を検証し、大量データのエクスポートは BullMQ で非同期に処理します。
- **ジョブと監視** — 定期ジョブの設定やサーバーと Redis の状態確認ができます。お知らせの公開、エクスポートの完了、セッションの失効を SSE でリアルタイムに通知します。
- **開発ツールとドキュメント** — `pnpm gen:module` を実行すると、Plop がフロントエンドとバックエンドのモジュールを一括生成します。Fumadocs で構築した [3 言語対応の公式サイト](https://tenson.dev)を Cloudflare Pages で公開しています。

## システム構成

```mermaid
flowchart TB
  Browser --> Edge["Caddy / Vite Dev Proxy"]
  Edge -->|Pages| Admin["apps/admin · TanStack Start :3000"]
  Edge -->|"/api/* · /doc · /reference"| API["apps/api · Hono :3001"]
  Admin -->|SSR| API
  API -->|Enqueue| Redis["Redis 7 · BullMQ"]
  Redis -->|Dispatch| Worker["Dedicated Worker · apps/api<br/>Scheduled Jobs · Knowledge Indexing<br/>Exports · Mail · Webhooks"]
  API & Worker --> DB["PostgreSQL 17<br/>ltree · pgvector"]
  API & Worker --> Files["S3 / RustFS"]
  API & Worker -.-> Models["LLM Providers / Ollama"]
  API -.-> Tools["MCP Servers<br/>Sandbox Gateway"]
  API -.-> Traces["Phoenix / Langfuse"]
```

本番環境では Caddy がリクエストを振り分け、専用の Worker が BullMQ のジョブを処理します。ローカル開発では Vite のプロキシを使い、既定では API プロセス内で Worker を実行します。破線は任意の外部連携を示します。

- [同一オリジンでの API アクセス · ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md) — ブラウザーは同一オリジンのパスから API を呼び出します。管理画面のサーバーサイドレンダリングでも、HTTP 経由で API からデータを取得します。
- [シングルテナント優先 · ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md) — v0.2.0 ではシングルテナント構成を採用し、データの読み書きに共通のデータ範囲チェックを適用します。
- [業務に依存しない共通基盤 · ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md) — コアは共通機能と宣言的な拡張ポイントを提供します。業種固有の処理や外部チャネルとの連携は、利用側のモジュールに実装します。

## ワークスペース構成

| パス                       | 役割                                                                                                    |
| :------------------------- | :------------------------------------------------------------------------------------------------------ |
| `apps/admin`               | TanStack Start の管理画面、静的ルートガード、エージェントのワークスペース                               |
| `apps/api`                 | Hono OpenAPI サービス、認証・認可、Worker のエントリーポイント                                          |
| `apps/web`                 | Fumadocs と MDX で構築した 3 言語対応の公式サイトとドキュメント                                         |
| `packages/shared`          | 共通の Zod スキーマ、権限カタログ、データ範囲の型、エラーコード                                         |
| `packages/db`              | Drizzle ORM のスキーマ、マイグレーション、フィールド暗号化、データ範囲を適用するクエリ                  |
| `packages/api-client`      | OpenAPI から生成した `openapi-fetch` と React Query の SDK                                              |
| `packages/ui`              | [デザインシステム](./DESIGN.md)に基づく shadcn/ui、`@ui-sdk/react`、Tiptap 3、AI 向け UI コンポーネント |
| `packages/metering`        | AI 使用量のイベントとサーバー側の上限チェック                                                           |
| `packages/agent`           | エージェントのランタイム、クライアント、UI バインディング、組み込みスキル                               |
| `services/sandbox-gateway` | コンテナ内でコードを実行するセルフホスト型のゲートウェイ（任意）                                        |
| `tooling/plop`             | フルスタックのモジュール生成ツール                                                                      |
| `tooling/tsconfig`         | 共通の TypeScript 設定                                                                                  |
| `docker/`                  | API と管理画面のマルチステージビルド用 Dockerfile、PostgreSQL 初期化スクリプト、Caddyfile               |
| `ops/`                     | Helm チャート（`ops/helm/tenson`）とバックアップ・復元スクリプト                                        |
| `docs/adr/`                | アーキテクチャ決定記録（ADR-0001 ～ ADR-0032、全 31 件）                                                |
| `GLOSSARY.md`              | プロジェクトで使用するドメイン用語と定義                                                                |

## クイックスタート

### ローカル開発

Node.js 24 LTS（`>= 24.10.0`）、pnpm `11.25.0`、Docker と Docker Compose を用意してください。ローカルで音声や動画を処理する場合は FFmpeg（`ffmpeg` と `ffprobe`）も必要です。リポジトリのルートで次のコマンドを実行します。

```bash
cp .env.example .env && pnpm install
pnpm infra:up
pnpm db:migrate && pnpm db:seed
pnpm dev
```

> [!NOTE]
> ローカル環境で空のデータベースに初期データを投入すると、スーパー管理者（Super Admin）が作成されます。既定のユーザー名は `admin`、パスワードは `Aa123456!` です。この認証情報はローカル開発でのみ使用してください。

### ローカルの接続先

| サービス                                              | URL                              |
| :---------------------------------------------------- | :------------------------------- |
| 管理画面                                              | http://localhost:3000            |
| API のレディネスチェック                              | http://localhost:3001/readyz     |
| Scalar API リファレンス                               | http://localhost:3001/reference  |
| RustFS コンソール                                     | http://localhost:9001            |
| Mailpit の受信トレイ                                  | http://127.0.0.1:18025           |
| 公式サイトとドキュメント（`pnpm dev:web` で別途起動） | http://localhost:3002/ja-JP/docs |

Tenson の起動にモデルの認証情報は不要です。初めてチャットを使うときは、[モデル管理](https://tenson.dev/ja-JP/docs/ai-agent)で言語モデルを有効にし、`/agent/settings` でチャット用に割り当てます。環境設定については[ローカル開発ガイド](https://tenson.dev/ja-JP/docs/getting-started)を参照してください。

### よく使うコマンド

```bash
pnpm dev                # 管理画面と API を起動
pnpm build              # 全ワークスペースをビルド
pnpm gen:module         # フルスタックのモジュールを生成

pnpm db:generate        # Drizzle スキーマからマイグレーションを生成
pnpm db:migrate         # マイグレーションを適用
pnpm db:seed            # 初期データを投入し権限カタログを同期

pnpm check              # フォーマット・Lint・アーキテクチャ・型・翻訳を検査
pnpm architecture:check # アーキテクチャテストを実行
pnpm i18n:check         # 3 言語の翻訳キーと ICU プレースホルダーを検査
pnpm openapi:check      # SDK を再生成して差分を検査
```

| テストコマンド           | 対象と前提条件                                                                                 |
| :----------------------- | :--------------------------------------------------------------------------------------------- |
| `pnpm test:unit`         | 単体・コンポーネント・アーキテクチャテスト。Docker は不要です。                                |
| `pnpm test:integration`  | API とデータベースの結合テスト。Docker が必要です。                                            |
| `pnpm test`              | 単体・結合テストとリポジトリの検査。Docker が必要です。                                        |
| `pnpm test:build`        | 管理画面とドキュメントサイトのビルド成果物を検証します。先に `pnpm build` を実行してください。 |
| `pnpm test:e2e`          | Playwright によるブラウザーテスト。Chromium と隔離したテスト環境が必要です。                   |
| `pnpm test:scaffold-e2e` | モジュールの生成手順を検証します。作業ツリーを一時的に変更するため、単独で実行してください。   |

## 本番環境へのデプロイ

GHCR から v0.2.0 の公開イメージを取得します。`linux/amd64` と `linux/arm64` に対応しています。Worker とデータベースのマイグレーションにも API イメージを使用します。

- `ghcr.io/tenson-dev/tenson-api:0.2.0`
- `ghcr.io/tenson-dev/tenson-admin:0.2.0`

新規にデプロイする場合は、リポジトリのルートで設定テンプレートをコピーします。既存の環境を更新する場合は、先に[アップグレードと移行](https://tenson.dev/ja-JP/docs/deployment/operations)（[リポジトリ版](./apps/web/content/docs/deployment/operations.ja-JP.mdx)）を確認してください。

```bash
cp .env.production.example .env.production
```

`.env.production` の `API_IMAGE` と `ADMIN_IMAGE` に上記のイメージを指定します。ドメイン、HTTPS の URL、データベースと Redis のパスワード、用途ごとに異なるシークレット、非公開の S3 ストレージを設定します。最初のスーパー管理者を作成するため、現在のシェルで `SEED_SUPER_ADMIN_EMAIL` と `SEED_SUPER_ADMIN_PASSWORD` を環境変数としてエクスポートしてください。

```bash
pnpm prod:config
docker compose --env-file .env.production -f docker-compose.prod.yml pull api admin
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm migrate
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm --no-deps \
  --env SEED_SUPER_ADMIN_EMAIL --env SEED_SUPER_ADMIN_PASSWORD \
  api node --conditions=production --enable-source-maps apps/api/dist/scripts/seed.js
pnpm prod:up
```

起動後に `APP_URL` からログインし、`/livez` と `/readyz` の応答を確認します。

[デプロイガイド](https://tenson.dev/ja-JP/docs/deployment)（[リポジトリ版](./apps/web/content/docs/deployment/index.ja-JP.mdx)）ではイメージ選択と初期化手順を解説しています。クラスター構成は [Kubernetes と Helm](https://tenson.dev/ja-JP/docs/deployment/kubernetes)（[Helm チャート](./ops/helm/tenson)）、[バックアップ](./ops/backup.sh)と[復元](./ops/restore.sh)は[運用ガイド](https://tenson.dev/ja-JP/docs/deployment/operations)を参照してください。任意の[サンドボックスゲートウェイ](./services/sandbox-gateway/README.md)は個別にデプロイします。

## ドキュメント・ロードマップ・設計判断

- [オンラインドキュメント](https://tenson.dev/ja-JP/docs) · `pnpm dev:web` でローカルプレビュー
- [プロダクトロードマップ（#54）](https://github.com/tenson-dev/tenson/issues/54) · [GitHub マイルストーン](https://github.com/tenson-dev/tenson/milestones)
- [ドメイン用語集](./GLOSSARY.md) · [デザインシステム](./DESIGN.md)

<details>
<summary>アーキテクチャ決定記録（ADR-0001 ～ ADR-0040、全 39 件）</summary>

- [ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md) · 管理画面と独立した API の同一オリジン構成
- [ADR-0002](./docs/adr/0002-openapi-static-codegen-over-rpc.md) · RPC に代わる OpenAPI からの静的コード生成
- [ADR-0004](./docs/adr/0004-ltree-org-tree-and-app-layer-datascope.md) · `ltree` による部門ツリーとアプリケーション層でのデータ範囲の適用
- [ADR-0005](./docs/adr/0005-code-owned-permissions-and-static-routes.md) · コードで定義する権限と静的ルート
- [ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md) · シングルテナント優先の設計とマルチテナント版の分離
- [ADR-0007](./docs/adr/0007-fumadocs-web-docs-site.md) · Fumadocs による公式サイトとドキュメント
- [ADR-0008](./docs/adr/0008-preference-driven-fullstack-i18n.md) · ユーザー設定に基づくフロントエンドとバックエンドの多言語対応
- [ADR-0009](./docs/adr/0009-user-timezone-preferences-and-cron-utc-boundary.md) · ユーザーのタイムゾーンと UTC によるジョブのスケジュール管理
- [ADR-0010](./docs/adr/0010-polymorphic-entity-translations-for-dynamic-data.md) · 動的データのエンティティ翻訳
- [ADR-0011](./docs/adr/0011-native-cookie-session-authn-and-argon2id.md) · Cookie によるセッション管理と Argon2id
- [ADR-0012](./docs/adr/0012-code-owned-system-settings-over-system-configs.md) · コードで定義するシステム設定と設定値の上書き
- [ADR-0013](./docs/adr/0013-module-defined-excel-imports-and-exports.md) · モジュールごとに定義する Excel のインポートとエクスポート
- [ADR-0014](./docs/adr/0014-module-authorization-for-excel-files.md) · エクスポートファイルとインポートエラーレポートのモジュール単位の認可
- [ADR-0015](./docs/adr/0015-polymorphic-attachment-references.md) · 共通の添付参照と業務トランザクション
- [ADR-0016](./docs/adr/0016-source-based-file-retention.md) · ファイルの登録元に応じた保存と削除
- [ADR-0017](./docs/adr/0017-file-and-record-authorization.md) · ファイルと業務レコードの個別認可
- [ADR-0018](./docs/adr/0018-cookie-session-origins-and-optional-cors.md) · Cookie セッションで信頼するオリジンと任意の API CORS 設定
- [ADR-0019](./docs/adr/0019-user-soft-delete-and-db-runtime-hardening.md) · ユーザーの論理削除とデータベース実行環境の強化
- [ADR-0020](./docs/adr/0020-record-bound-field-encryption-and-blind-index-rotation.md) · レコードに紐づくフィールド暗号化とブラインドインデックスの鍵のローテーション
- [ADR-0021](./docs/adr/0021-multi-factor-authentication-and-policy.md) · 多要素認証とポリシーの適用
- [ADR-0022](./docs/adr/0022-log-cold-archive-and-outbound-webhooks.md) · ログのエクスポート、削除前のコールドアーカイブ、送信 Webhook
- [ADR-0023](./docs/adr/0023-user-scoped-agent-memory-in-account-center.md) · アカウントセンターでのユーザー別エージェントメモリ管理
- [ADR-0024](./docs/adr/0024-ai-agent-module-and-console-architecture.md) · AI エージェントモジュールと管理画面の構成、AI 専用の使用量計測
- [ADR-0025](./docs/adr/0025-agent-model-connections.md) · モデル接続による認証情報の共有
- [ADR-0026](./docs/adr/0026-agent-model-assignments.md) · チャット、メモリ、評価、添付ファイルの文字起こしへのモデル割り当て
- [ADR-0027](./docs/adr/0027-optional-agent-model-assignments.md) · チャット以外の用途でのモデル割り当ての任意化
- [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md) · 業務に依存しない共通基盤の責務
- [ADR-0029](./docs/adr/0029-always-on-agent-and-metering.md) · AI エージェントと使用量計測の常時提供
- [ADR-0030](./docs/adr/0030-upload-validation-and-scan.md) · 直接アップロードしたファイルの検証とスキャンポリシー
- [ADR-0031](./docs/adr/0031-credential-lifecycle.md) · パスワードのライフサイクルと認証情報の受け渡し
- [ADR-0032](./docs/adr/0032-bearer-credentials-and-enterprise-sso.md) · Bearer 認証情報と企業向けシングルサインオン
- [ADR-0033](./docs/adr/0033-knowledge-base-multilingual-fts-parent-child-and-parsers.md) · ナレッジベースの多言語全文検索、親子セクション分割、プラガブルなドキュメントパーサー
- [ADR-0034](./docs/adr/0034-web-seo-geo-and-indexation-boundaries.md) · 公開サイトの SEO/GEO 面とアプリ横断のインデックス境界
- [ADR-0035](./docs/adr/0035-domain-event-registry-and-webhook-ops.md) · コードファーストのドメインイベント登録簿と送信 Webhook 運用
- [ADR-0036](./docs/adr/0036-native-queue-ops-and-storage-prefix-ownership.md) · 秘匿化されたネイティブ BullMQ キュー運用と宣言的ストレージプレフィックス所有権
- [ADR-0037](./docs/adr/0037-squash-merge-conventional-commits-and-changelog.md) · Squash Merge 専用マージ方針、Conventional Commits、変更履歴生成フロー
- [ADR-0038](./docs/adr/0038-public-docs-ia-and-writing-standards.md) · 公開ドキュメントの情報設計と執筆基準
- [ADR-0039](./docs/adr/0039-access-diagnosis-and-role-matrix-boundaries.md) · アクセス診断とロール・部門の可視性境界の統一
- [ADR-0040](./docs/adr/0040-agent-definition-versioning-and-run-evidence.md) · エージェント定義のバージョン管理、統合機能バインディング、コンプライアンス実行証跡チェーン

</details>

## コントリビューション・セキュリティ・ライセンス

Issue やプルリクエストを作成する前に、[コントリビューションガイド](./CONTRIBUTING.md)と[行動規範](./CODE_OF_CONDUCT.md)をお読みください。脆弱性を発見した場合は、[セキュリティポリシー](./SECURITY.md)に従って非公開でご報告ください。

[変更履歴](./CHANGELOG.md) · [MIT ライセンス](./LICENSE)
