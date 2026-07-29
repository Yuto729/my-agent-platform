# my-agent-platform アーキテクチャ設計書

v0時点(本番デプロイ済み)のアーキテクチャ全体をまとめた設計ドキュメント。当初の実装計画から、実際の開発・デプロイを通じて変更・確定した内容に更新している。

## 概要

Claude Agent SDK(サブスクリプション認証)をランタイムとする、自作Slackエージェント基盤。`agents/<name>/agent.yaml`でエージェントを定義し、1つのSlack Botから`@bot名 <agent-name>`で複数エージェントを使い分けられる。Slackコネクタとエージェントループを完全に分離した構成。

## システム構成図

```mermaid
flowchart TB
    User["Slackユーザー"]
    Slack["Slack Workspace"]

    subgraph GCP["GCPプロジェクト: my-agent-platform-bot"]
        direction TB

        subgraph SC["Cloud Run: slack-connector (公開)"]
            direction TB
            Receiver["receiver\nPOST /slack/events"]
            Worker["worker\nPOST /internal/tasks/process"]
        end

        CloudTasks[("Cloud Tasks\nagent-tasksキュー")]
        Firestore[("Firestore\n(session store)")]
        SecretManager[("Secret Manager")]

        subgraph AgentSvc["Cloud Run: agent (非公開・IAM認証)"]
            AgentAPI["POST /v1/agents/:name/sessions/:id/messages\nGET /v1/agents"]
        end
    end

    ClaudeSDK["Claude Agent SDK\n(Claude Code CLIサブプロセス)"]

    User -- "メンション/返信" --> Slack
    Slack -- "Events APIウェブフック\n(署名検証)" --> Receiver
    Receiver -- "署名検証→enqueue→即200" --> CloudTasks
    CloudTasks -- "トリガー" --> Worker
    Receiver <-. "スレッド↔セッション\n参照/作成" .-> Firestore
    Worker <-. "resume/model/effort\n参照/更新" .-> Firestore
    Worker -- "SSEストリーミング呼び出し\n(Cloud Run IDトークン認証)" --> AgentAPI
    AgentAPI --> ClaudeSDK
    Worker -- "chat.postMessage/update/delete" --> Slack
    Slack -- "回答表示" --> User
    Receiver -.->|"シークレット参照"| SecretManager
    Worker -.->|"シークレット参照"| SecretManager
    AgentAPI -.->|"シークレット参照"| SecretManager
```

- Slackを知っているのは `slack-connector` のみ。`agent` は完全にプラットフォーム非依存(text in → イベントstream out)。
- ローカル開発時はCloud Tasksの代わりに`LocalTaskQueue`、Firestoreの代わりに`MemorySessionStore`を使い、GCPなしで動作確認できる(`GOOGLE_CLOUD_PROJECT`未設定時に自動フォールバック)。

## メッセージ処理シーケンス

```mermaid
sequenceDiagram
    participant S as Slack
    participant R as slack-connector (receiver)
    participant CT as Cloud Tasks
    participant W as slack-connector (worker)
    participant FS as Firestore
    participant A as agent (Cloud Run)
    participant SDK as Claude Agent SDK

    S->>R: POST /slack/events (署名付き)
    R->>R: 署名検証・イベント分類(mention/thread_message/ignore)
    alt スレッド開始時のみ
        R->>R: ディレクティブ解析(@bot agent-name)
    end
    R->>FS: セッション作成/参照 (agentName確定・以後固定)
    R-->>S: 200 (即時ack)
    R->>CT: タスクenqueue

    CT->>W: トリガー
    W->>S: chat.postMessage("🤔 考え中…")
    W->>A: POST /v1/agents/:name/sessions/:id/messages (IDトークン付き)
    A->>SDK: query({ resume, model, effort, ... })

    loop ストリーミング
        SDK-->>A: text_delta / tool_call / tool_result / thinking
        A-->>W: SSE (heartbeatで長いツール呼び出しにも対応)
        A->>A: tool_use/thinkingを構造化ログ出力(Slackには出さない)
        opt textが増分
            W->>S: chat.update(間引き, mrkdwn変換込み)
        end
    end

    SDK-->>A: done (finalText, sdkSessionId)
    A-->>W: SSE done
    W->>FS: sdkResumeId更新
    W->>S: chat.delete(プレースホルダ)
    W->>S: chat.postMessage(最終回答, mrkdwn変換)
```

## 決定事項サマリ

| 項目                       | 決定                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 言語                       | TypeScript統一                                                                                                                       |
| ランタイム                 | Bun(テスト・typecheck含め極力Bunで完結)                                                                                              |
| パッケージ管理             | Bun workspaces                                                                                                                       |
| HTTPフレームワーク         | Hono(SSE対応、Bunとの親和性)                                                                                                         |
| Lint/Format                | Biome(1ツールでlint+format完結)                                                                                                      |
| テスト                     | `bun:test`                                                                                                                           |
| ロギング                   | pino(構造化JSON、stdout→Cloud Loggingが閲覧UIを兼ねる。Slack上には出さない)                                                          |
| Slack連携                  | Events API(Webhook)、`@slack/web-api`を直接使用(Boltは不使用)。Socket Modeは無効化必須                                               |
| キュー                     | Cloud Tasks(本番) / LocalTaskQueue(開発)                                                                                             |
| セッションストア           | インターフェース化。デフォルトはインメモリ、`GOOGLE_CLOUD_PROJECT`設定時はFirestore                                                  |
| カスタムツール             | `packages/custom-tools`の`functions.yaml` + `createSdkMcpServer`(インプロセスMCP)。エージェントの`tools.allow`でフィルタしてから登録 |
| Markdown変換               | `slackify-markdown`(バージョン固定)でClaudeの標準MarkdownをSlack mrkdwnへ変換                                                        |
| ストリーミング表示の後始末 | 完了時は`chat.update`ではなく`chat.delete`+`chat.postMessage`(Slackの「(編集済み)」表示を避けるため)                                 |
| サービス間認証             | Cloud Run標準の`PORT`環境変数、Google発行のIDトークン(メタデータサーバー経由、ローカルでは自動フォールバック)                        |
| Claude認証                 | `claude setup-token`で発行する`CLAUDE_CODE_OAUTH_TOKEN`(サブスクリプション課金、個人利用スコープ)                                    |
| CI/CD認証                  | Workload Identity Federation(長期鍵をGitHub Secretsに保存しない)                                                                     |

## ディレクトリ構成

```
my-agent-platform/
  package.json                 # bun workspaces root
  bunfig.toml
  tsconfig.base.json
  biome.json
  .env.example
  .github/workflows/
    ci.yml                      # format/lint/typecheck/testを並列ジョブで実行
    deploy.yml                  # タグpush(v*.*.*)/手動トリガーのみ、WIF経由でCloud Runへデプロイ

  agents/
    default/
      agent.yaml
      .mcp.json
      skills/.gitkeep

  apps/
    slack-connector/
      src/
        index.ts                # Hono app (receiver + internal/tasks/process ルート)
        receiver.ts              # 署名検証・イベント分類・ディレクティブ解析・enqueue
        worker.ts                # セッション解決・agent呼び出し・Slack投稿
        config.ts
        agentClient.ts           # agentサービスへのSSEクライアント(IDトークン付与)
        googleIdToken.ts         # Cloud Runメタデータサーバーからのトークン取得
        slack/
          verifySignature.ts
          threadSession.ts       # スレッド↔セッション対応、メンション判定
          agentDirective.ts      # `@bot agent-name`ディレクティブ解析
          streamingReply.ts      # 「考え中」プレースホルダ→間引きchat.update→delete+repost
          markdownToMrkdwn.ts    # slackify-markdownラッパー
        queue/
          taskQueue.ts            # interface
          localTaskQueue.ts
          cloudTasksQueue.ts
      test/
      Dockerfile

    agent/
      src/
        index.ts                 # GET /v1/agents, POST /v1/agents/:name/sessions/:id/messages → SSE(heartbeat付き)
        configLoader.ts          # agent.yaml(zod検証) → SDK options、env: {...process.env, ...config.env}
        customTools.ts           # functions.yaml → createSdkMcpServer(フィルタ済み)
        sessionConfigTool.ts     # update_session_config(会話中のmodel/effort変更)
        sdkClient.ts             # query()呼び出しラッパー(差し替え可能)
        fakeSdkClient.ts         # テスト用
      test/
      Dockerfile

  packages/
    shared-types/
      src/agentConfig.ts        # agent.yaml zodスキーマ
      src/functionDef.ts        # functions.yaml zodスキーマ
      src/sseEvents.ts          # Connector⇔Agent間のイベント契約、DEFAULT_AGENT_NAME等
    logger/
      src/index.ts              # pinoベースの構造化ロガー
    session-store/
      src/types.ts              # SessionStore interface(agentNameはwrite-once)
      src/memoryStore.ts
      src/firestoreStore.ts     # 本番用
    custom-tools/
      functions.yaml
      bin/get_current_time.sh
      src/loadFunctionDefs.ts
      src/buildCustomToolsServer.ts
```

## スレッド=セッション=エージェント固定設計

- キーは `channel:thread_ts`。
- `app_mention`(スレッド外)を受けたら新規セッションを作成し、そのメッセージへの返信としてスレッドを開始する。
- **ディレクティブ解析(`@bot名 <agent-name>`)が有効なのはスレッド開始時のみ**。`agents/`配下に実在するディレクトリ名と一致すればそのエージェントに、一致しなければ`default`にフォールバック(プログラムが「エージェントが指定されなかったため`default`を使用します」と通知)。
- 一度セッションが作られたら`agentName`は書き込み専用(write-once)で、以後のメンション・スレッド内返信では変更されない。これは、Agent SDKの`resume`(会話履歴の再開)が別エージェントの`cwd`/system prompt/ツール構成を跨ぐことになる不整合を避けるため。
- スレッド内の`message`イベントは、`channel:thread_ts`に対応する既存セッションがあれば**メンション無しでも**継続扱いにする。対応セッションがなければ無視する。
- Bot自身の発言(`bot_id`一致)は無視してループを防ぐ。
- 必要なSlackイベント購読: `app_mention`, `message.channels`, `message.groups`, `message.im`, `message.mpim`。**Socket Modeは必ずOFF**(ONのままだとEvents APIのRequest URLにイベントが届かない)。

## ストリーミング表示

1. 受付時に即「🤔 考え中…」を`chat.postMessage`。
2. Agentからのテキスト差分を受信するたびバッファし、`slackify-markdown`で変換した上で一定間隔(既定1.5秒)で`chat.update`。
3. 完了時は**追加の`chat.update`ではなく、プレースホルダを`chat.delete`して新規に`chat.postMessage`**。Slackは`chat.update`されたメッセージに恒久的な「(編集済み)」ラベルを付け、これを消すAPIフラグが無いため。
4. エラー時は`chat.update`でエラーメッセージを表示(「(編集済み)」が残っても実害が小さいため据え置き)。

## ロギング方針

- `tool_use` / `tool_result` / `thinking`ブロックは必ず構造化ログ(pino, JSON)としてstdoutへ出力する(サンプリングしない)。
- SlackにはUIとして表示しない(コンテキスト・チャンネルを汚さないため)。閲覧はCloud Logging(本番)やローカルのpino-pretty(開発)を用いる。

## エージェント間の疎結合と会話継続の仕組み

- `apps/agent`は`AGENTS_ROOT_DIR`配下の全エージェントを1プロセスで提供する(`GET /v1/agents`で一覧、`POST /v1/agents/:name/sessions/:id/messages`で実行)。
- 各リクエストは単発入力モード(`resume: sdkResumeId`)。プロセスを常駐させたストリーミング入力モードは、サーバーレス構成(Cloud Tasksでメッセージごとに新規ワーカー呼び出し)と相性が悪いため不採用。
- 会話中のmodel/effort変更は`update_session_config`ツール(`agent.yaml`の`tools.allow`で明示的に許可した場合のみ登録)で対応。エージェントアプリはSlack/session-storeを一切知らないため、ツールは要求内容をJSONで`tool_result`として返すだけ。`worker.ts`がその`tool_result`を検知して`session-store`へ永続化する。反映は次の発言から。
- 長時間かかるツール呼び出し(WebFetch等)でCloud Run/Bunのアイドルタイムアウトが接続を切らないよう、`apps/agent`はSSEストリームに15秒間隔のハートビートコメントを挿入する(`raceWithHeartbeat`)。

## 認証・シークレット管理

| 対象                                                    | 方式                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Agent SDK                                        | `claude setup-token`で発行した`CLAUDE_CODE_OAUTH_TOKEN`(サブスクリプション課金、個人利用前提)。Secret Managerで管理                                                                                                                                                                                                             |
| Slack → slack-connector                                 | `--allow-unauthenticated`(SlackはGCP IAMを扱えないため)。代わりにアプリ層でSigning Secretによる署名検証                                                                                                                                                                                                                         |
| Cloud Tasks → slack-connector `/internal/tasks/process` | 共有シークレットヘッダ(`INTERNAL_TASK_SECRET`)。**本番投入前にOIDCトークン検証への強化が未対応事項として残っている**                                                                                                                                                                                                            |
| slack-connector → agent                                 | `--no-allow-unauthenticated`。slack-connectorの実行サービスアカウントに`roles/run.invoker`を付与し、Cloud Run/GCEメタデータサーバーから取得したGoogle発行IDトークンを`Authorization: Bearer`で送信(`apps/slack-connector/src/googleIdToken.ts`)。ローカル開発時はメタデータサーバーが無いため自動的にヘッダ無しにフォールバック |
| GitHub Actions → GCP                                    | Workload Identity Federation。長期鍵は保存せず、リポジトリ限定のOIDCトークンで`github-deployer`サービスアカウントを一時的に借用                                                                                                                                                                                                 |

## デプロイ済みGCPリソース(プロジェクト: `my-agent-platform-bot`)

| リソース                     | 設定                                                                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloud Run: `agent`           | `asia-northeast1`、`--no-allow-unauthenticated`、メモリ1Gi、タイムアウト600秒                                                                                  |
| Cloud Run: `slack-connector` | `asia-northeast1`、`--allow-unauthenticated`、タイムアウト600秒                                                                                                |
| Cloud Tasks                  | `agent-tasks`キュー、`asia-northeast1`                                                                                                                         |
| Firestore                    | `(default)`データベース、Native mode、`asia-northeast1`                                                                                                        |
| Secret Manager               | `claude-code-oauth-token` / `slack-bot-token` / `slack-signing-secret` / `internal-task-secret`                                                                |
| Artifact Registry            | `agent-platform`(Dockerリポジトリ、`asia-northeast1`)                                                                                                          |
| 予算アラート                 | 月¥150(≒$1)、50/90/100%到達でメール通知(自動停止は未実装)                                                                                                      |
| IAM: `github-deployer`       | `roles/run.admin` / `roles/artifactregistry.writer` / Cloud Run実行SAへの`roles/iam.serviceAccountUser`。WIF経由でこのリポジトリのGitHub Actionsのみが借用可能 |

## CI/CD

- **CI**(`.github/workflows/ci.yml`): push/PRのたびに`format` / `lint` / `typecheck` / `test`を並列ジョブで実行
- **Deploy**(`.github/workflows/deploy.yml`): CI通過を自動トリガーにしない。`v*.*.*`タグpushまたは手動`workflow_dispatch`でのみ、両アプリのDockerイメージをコミットSHAタグでビルド・push後、`gcloud run deploy --image`で更新(既存の環境変数・シークレット設定は引き継がれる)

## 動作確認の状況

- 各パッケージのユニットテスト(`bun test`、全74件パス)
- ローカル(agent + slack-connector + ngrok)でのSlack実機E2E確認
- Cloud Runデプロイ後、実Slackワークスペースからのメッセージでの本番E2E確認
- CIがPR上でgreenであることを確認済み(`gh pr checks`)

## 既知の制限・今後の課題

- Cloud Tasks→`/internal/tasks/process`の認証をOIDCトークン検証に強化する(現状は共有シークレット)
- `apps/slack-connector`はエージェント一覧を起動時に一度だけ取得してキャッシュする。エージェント追加時はデプロイ(再起動)が必要(動的リロード未対応)
- 予算アラートはメール通知のみで自動停止は未実装(Pub/Sub + Cloud Functionでの自動課金停止は見送り)

## GitHub MCP / git clone / Readwise OAuth (v0.2)

### GitHub

- `agents/default/.mcp.json`にGitHub公式のリモートMCPサーバー(`https://api.githubcopilot.com/mcp/`)を登録。認証は`GITHUB_TOKEN`(PAT)を`Authorization: Bearer`ヘッダとして注入する(`apps/agent/src/mcpConfigLoader.ts`が`${GITHUB_TOKEN}`プレースホルダを解決)。Docker-in-Dockerが使えないCloud Run上で動かす都合上、ローカルバイナリ版ではなくリモート版を採用した。`GITHUB_TOKEN`が未設定の環境では、GitHub MCPサーバーだけが登録されずスキップされる(他のツールは通常通り動く)。
- リポジトリのcloneは専用ツールを作らず、**モデル自身がBashで`git clone`を実行する**方式にした(専用ツールは柔軟性が低く、git操作の幅を狭めてしまうため)。認証は`GIT_ASKPASS`(`apps/agent/bin/git-askpass.sh`。`GITHUB_TOKEN`が設定されている場合のみ有効化)と、ユーザー名を`x-access-token`に固定するcheck-in済みの`gitconfig`(`GIT_CONFIG_GLOBAL`経由)の組み合わせで、モデルが書くコマンドやtool_use/tool_resultログにトークンが一切現れないようにしている(`apps/agent/src/configLoader.ts`の`gitCredentialEnv`)。
- cloneしたリポジトリはコンテナローカル(`/tmp/repos/<owner>/<repo>`という規約。`agent.yaml`のsystemPromptで指示)に置く前提。永続化・マウントはしない(コンテナ再作成のたびに作り直す)。`/tmp/repos`は`additionalDirectories`としてSDKに渡しているため、cwd外のこのパスでもRead/Grep等の読み取り系ツールが対話的な許可プロンプト無しで使える(Claude Agent SDKの権限モデルでは、読み取り系ツールはcwdまたは`additionalDirectories`配下でのみ無許可でアクセスできる)。
  - **重要**: `additionalDirectories`は、セッション開始時点でそのディレクトリが実在していないと効果を持たない(セッション開始後に`git clone`で作られても手遅れで、Readツールの許可プロンプトが出てしまう)。そのため`apps/agent/src/configLoader.ts`の`toSdkQueryOptions`は、毎リクエストで`CLONE_ROOT`を`mkdirSync(..., { recursive: true })`して存在を保証してから`additionalDirectories`に渡している。

### Readwise MCP と汎用OAuth基盤

- `packages/oauth-store`が、OAuth 2.0 Dynamic Client Registration(RFC 7591) + PKCEに対応した汎用OAuthクライアントと、トークン/仮登録(pending authorization)のストレージ(メモリ/Firestore)を提供する。プロバイダごとの差分は`packages/oauth-store/oauth-providers.yaml`の設定値のみに閉じ込めている。
- `apps/agent`はリクエストごとに、認証済みプロバイダ(現状はReadwiseのみ)のMCPサーバーを`OAuthTokenStore`から取得したアクセストークンで動的に登録する(`.mcp.json`には書かない。ヘッダのトークン値が時間とともに変わるため)。有効なトークンが無ければ、そのプロバイダのMCPサーバーは単に登録されない。
- エージェントは汎用の`initiate_oauth`ツール(`apps/agent/src/oauthTool.ts`)を1つだけ持つ。モデルが指定できるのは`providerId`のみで、認可・トークンエンドポイントは常に固定の`oauth-providers.yaml`から解決される(プロンプトインジェクションでモデルに任意のOAuthエンドポイントへ認可させることはできない)。
- 認証フロー: `initiate_oauth`が認可URLをSlackへの返信に含める→ユーザーがスマホ等でアクセス→Readwiseが`slack-connector`の`GET /oauth/:providerId/callback`へリダイレクト(slack-connectorが唯一の公開サービスであるため、コールバックは常にここに置く)→コードをトークンに交換して`OAuthTokenStore`に保存→(可能なら)元のSlackスレッドへ完了通知を投稿。
- `state`パラメータは署名付きではなく、サーバー側で発行・保持する使い捨ての乱数トークンで、`{providerId, sessionId, codeVerifier, clientId, clientSecret, redirectUri}`と紐付けて保存し、コールバック時に一度きり取り出す(`PendingAuthorizationStore.consume`)。これによりCSRF・リプレイの両方を防ぐ。
- 動的登録で得た`client_id`/`client_secret`はトークンと一緒に保存し、リフレッシュ時に**再利用する**(リフレッシュのたびに新規登録すると、refresh_tokenが古いclientに紐付いたまま無効になるため)。
- **重要な制約**: `apps/agent`と`apps/slack-connector`は別プロセス(別Cloud Runサービス)なので、`PendingAuthorizationStore`/`OAuthTokenStore`は本番では必ずFirestore(`GOOGLE_CLOUD_PROJECT`設定時)を使う。インメモリ実装は単一プロセス内のテスト/ローカル開発でのみ有効で、ローカルで2アプリを別プロセスとして動かした場合のE2E確認にはFirestoreエミュレータか実プロジェクトの設定が必要。
- 初回のReadwise認証はSlack経由でも可能だが、それとは別に「手元ターミナルで`npx mcp-remote https://mcp2.readwise.io/mcp`を実行し一度だけ認証する」という簡易な代替手段も残している。前者は`apps/agent`/`apps/slack-connector`が持つ`OAuthTokenStore`に保存され、後者は`~/.mcp-auth`配下にmcp-remote自身が保存する、という別々の保存先になる点に注意(混在させない)。

#### 認証フロー(シーケンス図)

`initiate_oauth`の実行(=認可URL発行)と`GET /oauth/:providerId/callback`の実行(=code→token交換)は、別プロセス・別リクエストとして時間的に切り離されている。この間を`PendingAuthorizationStore`が橋渡しする。

```mermaid
sequenceDiagram
    participant U as ユーザー(Slack/スマホ)
    participant A as apps/agent
    participant PS as PendingAuthorizationStore
    participant TS as OAuthTokenStore
    participant SC as apps/slack-connector
    participant RW as Readwise (認可/tokenサーバー)

    U->>A: 「readwiseのハイライト見せて」
    A->>TS: getValidAccessToken("readwise")
    TS-->>A: null(未認証)
    A->>A: readwise MCPサーバーを登録せず、initiate_oauthを呼ぶ判断
    A->>RW: POST /o/register/ (DCR、初回のみ)
    RW-->>A: client_id, client_secret
    A->>A: generatePkcePair() / generateState()
    A->>PS: save({state, providerId, sessionId, codeVerifier, clientId, clientSecret, redirectUri})
    A-->>U: 認可URL(authorizationEndpoint + state + code_challenge)をSlack返信に含める

    U->>RW: ブラウザで認可URLへアクセス→ログイン→許可
    RW-->>SC: GET /oauth/readwise/callback?code=...&state=...

    SC->>PS: consume(state)
    PS-->>SC: pendingレコード(見つかれば一度きり削除して返す)
    SC->>RW: POST /o/token/ (code + code_verifier + client_id/secret)
    RW-->>SC: access_token, refresh_token, expires_in
    SC->>TS: save("readwise", {accessToken, refreshToken, clientId, clientSecret, ...})
    SC->>U: (元スレッドへ)「✅ readwiseの認証が完了しました」

    U->>A: 同じ指示をもう一度送信
    A->>TS: getValidAccessToken("readwise")
    TS-->>A: 有効なaccessToken
    A->>RW: readwise MCP呼び出し(Authorization: Bearer accessToken)
    RW-->>A: ハイライトデータ
    A-->>U: 回答
```

#### プロバイダごとの認証状態(状態遷移図)

`apps/agent`がリクエストのたびに`getValidAccessToken`で評価している、プロバイダ単位の認証状態。

```mermaid
stateDiagram-v2
    [*] --> Unauthenticated

    Unauthenticated --> PendingAuthorization: initiate_oauthが呼ばれた\n(DCR+PKCE、stateをPendingAuthorizationStoreへ保存)

    PendingAuthorization --> Unauthenticated: 10分のTTL経過、\nコールバックが来ないまま失効
    PendingAuthorization --> Authenticated: コールバックでcode交換に成功\n(access/refresh tokenをOAuthTokenStoreへ保存)
    PendingAuthorization --> Unauthenticated: コールバックでcode交換に失敗

    Authenticated --> Authenticated: 有効期限内 → そのままaccessTokenを使う
    Authenticated --> Refreshing: 有効期限まで60秒未満

    Refreshing --> Authenticated: refresh成功\n(同じclient_id/secretを再利用、tokenを更新保存)
    Refreshing --> Authenticated: refresh失敗 → 失効直前のaccessTokenのまま使用継続(フォールバック)

    Authenticated --> Unauthenticated: MCP呼び出し自体が401\n(agentがinitiate_oauthの再実行をユーザーに促す)
```

### 新規環境変数

| 変数 | 用途 |
|---|---|
| `GITHUB_TOKEN` | GitHub MCP・git clone(GIT_ASKPASS経由)用のPersonal Access Token |
| `PUBLIC_APP_BASE_URL` | OAuthのredirect_uri構築に使う、slack-connectorの公開URL。`apps/agent`と`apps/slack-connector`の両方に同じ値を設定する必要がある |

### 今後の課題(追加分)

- `packages/oauth-store/oauth-providers.yaml`は現状readwiseのみのサンプル。実運用ツールの追加はここに追記していく
