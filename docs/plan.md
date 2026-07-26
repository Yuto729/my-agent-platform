# my-agent-platform 実装計画

## 概要

Claude Agent SDK(サブスクリプション認証)をランタイムとする、自作Slackエージェント基盤。
YAML(`agent.yaml`)+`.mcp.json`+`skills/`でエージェントを設定でき、Slackコネクタとエージェントループを完全に分離した構成で実装する。

## アーキテクチャ

```
Slack ─(Events API Webhook)─▶ slack-connector(receiver)
                                    │ 署名検証 → Cloud Tasksへenqueue → 即200
                                    ▼
                              Cloud Tasks
                                    │ トリガー
                                    ▼
                              slack-connector(worker)
                                    │ セッション解決(スレッド↔セッション)
                                    │ 「考え中…」プレースホルダ投稿
                                    │ HTTP SSEでストリーミング呼び出し
                                    ▼
                                 agent (Agent SDK ラッパー)
                                    │ agent.yaml読み込み → query()実行
                                    │ カスタムツール(インプロセスMCP)
                                    │ tool_use/thinkingを構造化ログ出力
                                    ▼
                              Claude Agent SDK (subscription auth)
```

- Slackを知っているのは `slack-connector` のみ。`agent` は完全にプラットフォーム非依存(text in → イベントstream out)。
- ローカル開発時はCloud Tasksの代わりに`LocalTaskQueue`(インプロセス即時実行)を使い、GCPなしで動作確認できる。

## 決定事項サマリ

| 項目 | 決定 |
|---|---|
| 言語 | TypeScript統一 |
| ランタイム | Bun(テスト・typecheck含め極力Bunで完結) |
| パッケージ管理 | Bun workspaces |
| HTTPフレームワーク | Hono(SSE対応、Bunとの親和性) |
| Lint/Format | Biome(1ツールでlint+format完結、oxlintより採用) |
| テスト | `bun:test` |
| ロギング | pino(構造化JSON、stdout→Cloud Loggingが閲覧UIを兼ねる。Slack上には出さない) |
| Slack連携 | Events API(Webhook)、`@slack/web-api`を直接使用(Boltは不使用) |
| キュー | Cloud Tasks(本番) / LocalTaskQueue(開発) |
| セッションストア | インターフェース化。デフォルトはインメモリ、本番はFirestore実装に差し替え可能 |
| カスタムツール | `packages/custom-tools`の`functions.yaml` + `createSdkMcpServer`(インプロセスMCP)。エージェントの`tools.allow`でフィルタしてから登録 |
| 認証 | `claude setup-token`で発行する`CLAUDE_CODE_OAUTH_TOKEN`をローカルは`.env.local`、本番はGitHub Secrets経由 |

## ディレクトリ構成

```
my-agent-platform/
  package.json                 # bun workspaces root
  bunfig.toml
  tsconfig.base.json
  biome.json
  .env.example
  .github/workflows/ci.yml

  agents/
    default/
      agent.yaml
      .mcp.json
      skills/.gitkeep

  apps/
    slack-connector/
      src/
        index.ts               # Hono app (receiver + worker routes)
        receiver.ts
        worker.ts
        config.ts
        slack/
          verifySignature.ts
          client.ts
          streamingReply.ts    # 「考え中」プレースホルダ→chat.update間引き更新
          threadSession.ts     # スレッド↔セッション対応、メンション判定
        queue/
          taskQueue.ts          # interface
          localTaskQueue.ts
          cloudTasksQueue.ts
      test/
      Dockerfile

    agent/
      src/
        index.ts                # POST /v1/sessions/:id/messages → SSE
        configLoader.ts         # agent.yaml(zod検証) → SDK options
        customTools.ts          # functions.yaml → createSdkMcpServer(フィルタ済み)
        sdkClient.ts            # query()呼び出しラッパー(差し替え可能)
      test/
      Dockerfile

  packages/
    shared-types/
      src/agentConfig.ts        # agent.yaml zodスキーマ
      src/functionDef.ts        # functions.yaml zodスキーマ
      src/sseEvents.ts          # Connector⇔Agent間のイベント契約
    logger/
      src/index.ts              # pinoベースの構造化ロガー
    session-store/
      src/types.ts              # SessionStore interface
      src/memoryStore.ts
      src/firestoreStore.ts     # 本番用(GCPプロジェクト未設定時は未使用)
    custom-tools/
      functions.yaml
      bin/get_current_time.sh
      src/loadFunctionTools.ts
```

## スレッド=セッション設計

- キーは `channel:thread_ts`。
- `app_mention`(スレッド外)を受けたら新規セッションを作成し、そのメッセージへの返信としてスレッドを開始する。
- スレッド内の`message`イベントは、`channel:thread_ts`に対応する既存セッションがあれば**メンション無しでも**継続扱いにする。対応セッションがなければ無視する。
- Bot自身の発言(`bot_id`一致)は無視してループを防ぐ。
- 必要なSlackイベント購読: `app_mention`, `message.channels`, `message.groups`, `message.im`, `message.mpim`。

## ストリーミング表示

1. 受付時に即「🤔 考え中…」を`chat.postMessage`。
2. Agentからのテキスト差分を受信するたびバッファし、一定間隔(既定1.5秒)で`chat.update`。
3. 完了イベントで最終テキストに置き換え、思考中カーソルを除去。

## ロギング方針

- `tool_use` / `tool_result` / `thinking`ブロックは必ず構造化ログ(pino, JSON)としてstdoutへ出力する(サンプリングしない)。
- SlackにはUIとして表示しない(コンテキスト・チャンネルを汚さないため)。閲覧はCloud Logging(本番)やローカルのpino-pretty(開発)を用いる。

## 動作確認の範囲(今回のゴール)

実Slack App・実GCPプロジェクトは未準備のため、今回は以下を担保する。

- 各パッケージのユニットテスト(`bun test`)
  - 署名検証、スレッド/セッション判定、functions.yamlローダー、agent.yamlローダー、ストリーミング更新の間引きロジック
- `agent`アプリの起動確認(モック化したSDKクライアントでSSEエンドポイントが正しいイベント列を返すことを確認)
- `CLAUDE_CODE_OAUTH_TOKEN`取得後にそのまま実行できるスモークスクリプト(`bun run smoke:agent`)を用意しておく(今回は実行できないが、後で1コマンドで確認可能にする)
- CI(`bun install` → `biome check` → `tsc --noEmit`(各パッケージ) → `bun test`)をGitHub Actionsに用意

実Slack/実GCPとの結合は、認証情報とプロジェクトが揃った後のフォローアップとする。

## 実装順序

1. リポジトリ基盤(bun workspaces, tsconfig, biome, CI)
2. `packages/shared-types`
3. `packages/logger`
4. `packages/session-store`(interface + memory実装)
5. `packages/custom-tools`
6. `apps/agent`
7. `apps/slack-connector`
8. `agents/default/agent.yaml` `.mcp.json`
9. テスト整備・CI通過確認
10. README(セットアップ手順、認証取得手順、今後のデプロイ手順)整理
