# my-agent-platform

Claude Agent SDK(サブスクリプション認証)をランタイムとする、オリジナルのSlackエージェント基盤。
設計の全体像は [`docs/architecture.md`](docs/architecture.md) を参照。

## 構成

- `apps/slack-connector` — Slackとのやり取り専任(署名検証、スレッド=セッション管理、`chat.update`によるストリーミング表示)
- `apps/agent` — Claude Agent SDKのラッパー。`agent.yaml`を読み込み、SSEでイベントストリームを返す(Slackを一切知らないプラットフォーム非依存の実装)
- `packages/shared-types` — `agent.yaml`/`functions.yaml`のZodスキーマ、Connector⇔Agent間のイベント契約
- `packages/logger` — 構造化ロガー(pino)。tool_use/tool_result/thinkingは必ずログ出力し、Slackには表示しない
- `packages/session-store` — セッションストア(デフォルトはインメモリ、`GOOGLE_CLOUD_PROJECT`があればFirestore)
- `packages/custom-tools` — `functions.yaml`からインプロセスMCPツールを組み立てる
- `packages/oauth-store` — OAuth 2.0(DCR+PKCE)クライアントとトークン/仮認可ストア。詳細は`docs/architecture.md`の「GitHub MCP / clone_repo / Readwise OAuth (v0.2)」を参照
- `agents/default` — 最初のエージェント定義(`agent.yaml` / `.mcp.json` / `skills/`)

## セットアップ

```bash
brew install bun   # 未インストールの場合
bun install
cp .env.example .env
```

`.env`に以下を設定する。

| 変数 | 用途 |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | Agent SDKのサブスクリプション認証(下記参照) |
| `SLACK_BOT_TOKEN` / `SLACK_SIGNING_SECRET` | Slack App作成後に取得 |

## Claude Agent SDKの認証(`CLAUDE_CODE_OAUTH_TOKEN`)

ローカルでブラウザログインが必要なため、以下を手元のターミナルで直接実行してください(このセッションからは代行できません)。

```bash
claude setup-token
```

発行されたトークンを`.env`の`CLAUDE_CODE_OAUTH_TOKEN`に設定する。有効期限は概ね1年だが、本番運用ではSecret経由でのローテーションを想定しておくこと(`docs/architecture.md`参照)。

## ローカルでの動作確認

```bash
# agentアプリ単体を起動(agents/配下の全エージェントを提供する)
AGENTS_ROOT_DIR=./agents bun run --cwd apps/agent start

# 利用可能なエージェント名の一覧
curl http://localhost:8081/v1/agents

# 別ターミナルでSSEを直接叩いて確認
curl -N -X POST http://localhost:8081/v1/agents/default/sessions/test/messages \
  -H "Content-Type: application/json" \
  -d '{"text": "こんにちは"}'
```

`SLACK_BOT_TOKEN`/`SLACK_SIGNING_SECRET`が揃ったら、slack-connectorも起動できる。

```bash
bun run --cwd apps/slack-connector start
```

ローカルではCloud Tasksの代わりに`LocalTaskQueue`(インプロセス即時実行)が使われるため、GCPなしで受付→エージェント呼び出し→Slack返信までの流れを確認できる。ただしSlackから実際にWebhookを受けるには、`ngrok`等でこのプロセスを外部公開し、Slack App側のEvent Subscriptions URLに設定する必要がある(Slack App自体が未作成のため、今回のスコープ外)。

## テスト・型チェック・Lint

```bash
bun test
bun run typecheck
bun run lint
bun run format:check
```

すべてBunで完結する(CIも同様、`.github/workflows/ci.yml`参照。`format`/`lint`/`typecheck`/`test`は並列ジョブ)。

## CI/CD

CIとCDは別ワークフローに分離している。

- **CI**(`.github/workflows/ci.yml`): push/PRのたびに`format` / `lint` / `typecheck` / `test`の4ジョブを並列実行
- **Deploy**(`.github/workflows/deploy.yml`): **CI通過を自動トリガーにはしない**。`v*.*.*`形式のタグpush、または手動の`workflow_dispatch`でのみデプロイが走る。準備ができたコミットに明示的にタグを打つ運用
  - GCPへの認証はWorkload Identity Federation(長期鍵をGitHub Secretsに置かない方式)。`github-deployer`サービスアカウントを、このリポジトリ(`Yuto729/my-agent-platform`)からのGitHub Actionsのみが借用できる
  - `agent`/`slack-connector`それぞれのDockerイメージをコミットSHAタグでビルド・push後、`gcloud run deploy --image`で更新(既存のシークレット/環境変数/メモリ設定はCloud Run側に残っているものがそのまま引き継がれる)
  - 必要なリポジトリ変数(GitHub Secrets/Variables、`gh variable set`で設定済み):

    | 変数名 | 値 | 用途 |
    |---|---|---|
    | `GCP_WORKLOAD_IDENTITY_PROVIDER` | `projects/539492754680/locations/global/workloadIdentityPools/github-pool/providers/github-provider` | このリポジトリからのOIDCトークンをGCPに信頼させるWIF provider |
    | `GCP_SERVICE_ACCOUNT` | `github-deployer@my-agent-platform-bot.iam.gserviceaccount.com` | Actionsが借用するデプロイ専用サービスアカウント(`run.admin` / `artifactregistry.writer` / 実行時SAへの`iam.serviceAccountUser`を付与済み) |

    どちらも機密情報ではなく識別子なので、GitHub Secretsではなく**Variables**として設定している(`gh variable list --repo Yuto729/my-agent-platform`で確認可能)。

```bash
# リリースする時
git tag v0.1.0
git push origin v0.1.0
```

## 本番デプロイ済みリソース(GCPプロジェクト: `my-agent-platform-bot`)

- Cloud Run: `agent`(内部限定、`slack-connector`からのみIDトークン認証で呼び出し可) / `slack-connector`(公開、Slackからのwebhookを受信)
- Cloud Tasks: `agent-tasks`キュー(`asia-northeast1`)
- Firestore: `(default)`データベース、Native mode(セッションストア永続化)
- Secret Manager: `claude-code-oauth-token` / `slack-bot-token` / `slack-signing-secret` / `internal-task-secret`
- 予算アラート: 月¥150(≒$1)、50/90/100%到達でメール通知(自動停止は未実装、`docs/environment-setup.md`参照)

## 今回のスコープ外(フォローアップ)

- **Cloud Tasks→内部エンドポイントの認証強化**: 現状は共有シークレットヘッダのみ。本番投入前にOIDCトークン検証に切り替える
- **`packages/custom-tools/functions.yaml`**: 現状`get_current_time`のみのサンプル。実運用ツールはここに追記していく
- **エージェント一覧の動的リロード**: slack-connectorは起動時に一度だけ`agent`アプリから取得してキャッシュする。エージェントを追加したらCD経由の再デプロイ(＝再起動)が必要

## 会話中のモデル/エフォート変更

`update_session_config`ツール(`apps/agent/src/sessionConfigTool.ts`)を実装済み。`agents/default/agent.yaml`の`tools.allow`に
`mcp__session-config__update_session_config`が入っている場合のみ登録される。

- agentアプリはSlack/session-storeを一切知らないため、ツール自体は要求内容(model/effort)をJSONで`tool_result`として返すだけ
- slack-connectorの`worker.ts`がその`tool_result`を検知し、`session-store`へ永続化する
- 反映は次の発言から(ライブの`setModel()`は使っていない。理由は`docs/architecture.md`のストリーミング入力モードに関する議論を参照)

## 複数エージェントの使い分け

`agents/`配下にディレクトリを増やすだけで、複数のエージェントを1つのSlack Botから使い分けられる。

```
@bot名 <agent-name>
指示
```

- スレッドの最初の発言でエージェント名を指定するとそのエージェントに**スレッドの間ずっと固定される**。ディレクティブ(エージェント名指定)が認識されるのは**スレッド開始時のみ**で、一度セッションが作られた後は同じ単語で再メンションしても切り替わらず、そのままメッセージ本文として扱われる(`sdkResumeId`でのセッション再開が別エージェントのcwd/system prompt/ツール構成を跨ぐことになる不整合を避けるため)
- スレッド開始時にエージェント名が指定されなかった場合は`default`にフォールバックし、その旨をプログラムが投稿する(AIの判断ではなく、`apps/slack-connector/src/receiver.ts`のコード側で決定)
- 指定した文字列が`agents/`配下に実在するディレクトリ名と一致しない場合、エージェント名としては扱われず、そのままメッセージ本文の一部として扱われる(`apps/slack-connector/src/slack/agentDirective.ts`)
- `@bot名`と`<agent-name>`と指示文がそれぞれ別行でも、半角/全角スペース区切りでも認識される(区切り文字は空白なら何でもよい)
- 利用可能なエージェント名の一覧は、slack-connector起動時に`agent`アプリの`GET /v1/agents`を1回だけ取得してキャッシュする。**エージェントを追加した場合はslack-connectorの再起動が必要**(今回のスコープでは動的リロード未対応)
