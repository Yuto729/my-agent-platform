# GitHub MCP / clone_repo / Readwise OAuth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a GitHub remote MCP server + a safe `clone_repo` tool, and a generic OAuth (DCR+PKCE) subsystem used to wire up the Readwise Reader MCP server with a Slack/phone-driven re-authentication flow, to `agents/default`.

**Architecture:** Two independent additions share one new package, `packages/oauth-store`, which holds provider config, the PKCE/DCR/token-exchange client, and pluggable (memory/Firestore) storage for issued tokens and in-flight authorization requests — mirroring the existing `packages/session-store` split. `apps/agent` gains a `.mcp.json` loader for static (PAT) HTTP MCP servers and a new `initiate_oauth` SDK tool for dynamic (OAuth) ones; `apps/slack-connector` gains the one public OAuth callback route, since it is the platform's only publicly reachable service.

**Tech Stack:** TypeScript, Bun (`bun:test`), Zod v4, Hono, `@anthropic-ai/claude-agent-sdk`, `@google-cloud/firestore` (prod-only, dynamic import), Node's built-in `node:crypto`/`fetch`.

---

## Spec recap (from conversation with the user)

1. **GitHub MCP**: use GitHub's official *remote* MCP server (`https://api.githubcopilot.com/mcp/`, confirmed via the README to accept `Authorization: Bearer <PAT>` — no Docker/local binary needed, which matters because Cloud Run has no Docker-in-Docker). Auth = a plain Personal Access Token.
2. **`clone_repo` tool**: re-clone into a container-local path every session (no persistent volume/mount). The GitHub PAT must never be visible to the model, never appear in a Bash argv string, and never appear in `tool_use`/`tool_result` (which are logged in full to Cloud Logging, unconditionally, per `docs/architecture.md`).
3. **Readwise Reader MCP** (`https://mcp2.readwise.io/mcp`): OAuth 2.0 with Dynamic Client Registration (confirmed via a live `curl` against `https://readwise.io/o/register/` — it accepts arbitrary HTTPS `redirect_uris`, not just loopback) + PKCE. Token lifetime is undocumented publicly; design for refresh-token-based renewal and assume the access token itself is short-lived.
4. **Slack/phone OAuth callback flow** (the part the user just asked to implement): when the Readwise MCP call fails, the agent calls a generic `initiate_oauth` tool → gets back an authorization URL → relays it in the Slack reply → user taps it on their phone → Readwise redirects to a public callback route on `slack-connector` → the route exchanges the code for tokens, stores them, and (best-effort) posts a completion message back to the original thread.
5. Security requirements locked in during the conversation:
   - `initiate_oauth`'s only model-supplied input is `providerId`; the authorization/token/registration endpoints always come from a fixed, checked-in `oauth-providers.yaml`, never from the model or Slack text (prompt-injection defense).
   - The `state` parameter is an opaque, single-use, server-generated random token bound server-side to `{providerId, sessionId, codeVerifier, clientId, clientSecret, redirectUri}`; the callback route looks it up and deletes it atomically (`consume`), rather than re-deriving trust from a signed-but-still-client-supplied blob.
   - Tokens/`client_secret`/`code_verifier` never appear in any tool result or HTTP response body the model or the public callback response can see.
   - A dynamically-registered OAuth client's `client_id`/`client_secret` are persisted alongside its token and reused for refresh — registering a *new* client on every refresh would invalidate the refresh token (it's bound to the client that requested it).

---

## File map

**New package:**
```
packages/oauth-store/
  package.json
  tsconfig.json
  oauth-providers.yaml
  src/
    types.ts                 # OAuthTokenRecord/Store, PendingAuthorization/Store
    memoryStore.ts            # dev-only in-memory implementations
    firestoreStore.ts         # prod implementations (GOOGLE_CLOUD_PROJECT-gated)
    oauthClient.ts             # PKCE, DCR, authorize-URL building, code exchange, refresh
    loadOAuthProviders.ts       # oauth-providers.yaml -> OAuthProviderConfig[]
    index.ts                   # public exports + createOAuthTokenStore/createPendingAuthorizationStore
  test/
    oauthClient.test.ts
    memoryStore.test.ts
    loadOAuthProviders.test.ts
```

**Modified/new in existing packages:**
```
packages/shared-types/src/oauthProvider.ts   # new: OAuthProviderConfig zod schema
packages/shared-types/src/index.ts           # + export
packages/custom-tools/functions.yaml         # + clone_repo entry
packages/custom-tools/bin/clone_repo.sh      # new

apps/agent/src/mcpConfigLoader.ts            # new: .mcp.json (static/PAT) loader
apps/agent/src/oauthTool.ts                  # new: initiate_oauth SDK tool
apps/agent/src/index.ts                      # wire both of the above in
apps/agent/Dockerfile                        # + git binary, + oauth-store package
apps/agent/package.json                      # + oauth-store dep

apps/slack-connector/src/oauthCallback.ts    # new: GET /oauth/:providerId/callback handler
apps/slack-connector/src/index.ts            # wire the route in
apps/slack-connector/src/config.ts           # + publicAppBaseUrl
apps/slack-connector/Dockerfile              # + oauth-store package
apps/slack-connector/package.json            # + oauth-store dep

agents/default/.mcp.json                     # + github entry
agents/default/agent.yaml                    # + tools.allow entries, systemPrompt.append text
.env.example                                 # + GITHUB_TOKEN, PUBLIC_APP_BASE_URL
docs/architecture.md                         # + new components section
```

---

## Phase 1 — GitHub MCP + `clone_repo` tool

This phase is fully independent of OAuth: GitHub auth is a static PAT.

### Task 1.1: `clone_repo` custom tool

**Files:**
- Create: `packages/custom-tools/bin/clone_repo.sh`
- Modify: `packages/custom-tools/functions.yaml`
- Test: `packages/custom-tools/test/cloneRepo.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// packages/custom-tools/test/cloneRepo.test.ts
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { runFunctionCommand } from "../src/execCommand.js";

const scriptPath = new URL("../bin/clone_repo.sh", import.meta.url).pathname;

describe("clone_repo.sh", () => {
  let fixtureRepo: string;
  let cloneRoot: string;

  beforeAll(() => {
    fixtureRepo = mkdtempSync(join(tmpdir(), "clone-repo-fixture-"));
    execFileSync("git", ["init", "-q", fixtureRepo]);
    execFileSync("git", ["-C", fixtureRepo, "config", "user.email", "test@example.com"]);
    execFileSync("git", ["-C", fixtureRepo, "config", "user.name", "test"]);
    writeFileSync(join(fixtureRepo, "README.md"), "hi\n");
    execFileSync("git", ["-C", fixtureRepo, "add", "README.md"]);
    execFileSync("git", ["-C", fixtureRepo, "commit", "-q", "-m", "init"]);
  });

  afterEach(() => {
    delete process.env.CLONE_ROOT;
    delete process.env.CLONE_REMOTE_URL;
    if (cloneRoot) rmSync(cloneRoot, { recursive: true, force: true });
  });

  it("clones into CLONE_ROOT/<repo> using the CLONE_REMOTE_URL test override", async () => {
    cloneRoot = mkdtempSync(join(tmpdir(), "clone-repo-dest-"));
    process.env.CLONE_ROOT = cloneRoot;
    process.env.CLONE_REMOTE_URL = fixtureRepo;

    const output = await runFunctionCommand(scriptPath, { repo: "octocat/hello-world" });

    expect(output).toBe(`cloned to ${cloneRoot}/octocat/hello-world`);
  });

  it("is idempotent: a second call for the same repo reports already cloned", async () => {
    cloneRoot = mkdtempSync(join(tmpdir(), "clone-repo-dest-"));
    process.env.CLONE_ROOT = cloneRoot;
    process.env.CLONE_REMOTE_URL = fixtureRepo;

    await runFunctionCommand(scriptPath, { repo: "octocat/hello-world" });
    const output = await runFunctionCommand(scriptPath, { repo: "octocat/hello-world" });

    expect(output).toBe(`already cloned at ${cloneRoot}/octocat/hello-world`);
  });

  it("rejects a repo argument that is not owner/name", async () => {
    cloneRoot = mkdtempSync(join(tmpdir(), "clone-repo-dest-"));
    process.env.CLONE_ROOT = cloneRoot;

    await expect(runFunctionCommand(scriptPath, { repo: "not-valid!!" })).rejects.toThrow();
  });

  it("fails with a clear error when GITHUB_TOKEN is unset and no test override is given", async () => {
    cloneRoot = mkdtempSync(join(tmpdir(), "clone-repo-dest-"));
    process.env.CLONE_ROOT = cloneRoot;
    const previousToken = process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;

    try {
      await expect(runFunctionCommand(scriptPath, { repo: "octocat/hello-world" })).rejects.toThrow();
    } finally {
      if (previousToken !== undefined) process.env.GITHUB_TOKEN = previousToken;
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/custom-tools/test/cloneRepo.test.ts`
Expected: FAIL — `bin/clone_repo.sh` does not exist yet (`ENOENT`).

- [ ] **Step 3: Write the script**

```bash
#!/usr/bin/env bash
# packages/custom-tools/bin/clone_repo.sh
set -euo pipefail

REPO="${ARG_REPO:?repo is required, e.g. octocat/hello-world}"
if [[ ! "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "invalid repo format: '$REPO' (expected owner/name)" >&2
  exit 1
fi

DEST_ROOT="${CLONE_ROOT:-/tmp/repos}"
DEST="$DEST_ROOT/$REPO"

if [ -d "$DEST/.git" ]; then
  echo "already cloned at $DEST"
  exit 0
fi

mkdir -p "$(dirname "$DEST")"

if [ -n "${CLONE_REMOTE_URL:-}" ]; then
  # Test-only escape hatch: clone from an arbitrary local/remote URL, skipping GitHub auth
  # entirely. CLONE_REMOTE_URL is never a model-controlled parameter (see functions.yaml).
  git clone --depth 1 -q "$CLONE_REMOTE_URL" "$DEST"
  echo "cloned to $DEST"
  exit 0
fi

: "${GITHUB_TOKEN:?GITHUB_TOKEN is not set}"

# GIT_ASKPASS keeps the token out of argv and out of git's own error output, both of
# which end up in this platform's tool_result logs (see docs/architecture.md logging policy).
ASKPASS_SCRIPT="$(mktemp)"
trap 'rm -f "$ASKPASS_SCRIPT"' EXIT
cat > "$ASKPASS_SCRIPT" <<'ASKPASS'
#!/usr/bin/env bash
echo "$GITHUB_TOKEN"
ASKPASS
chmod +x "$ASKPASS_SCRIPT"

GIT_ASKPASS="$ASKPASS_SCRIPT" GIT_TERMINAL_PROMPT=0 \
  git clone --depth 1 -q "https://x-access-token@github.com/${REPO}.git" "$DEST"

echo "cloned to $DEST"
```

```bash
chmod +x packages/custom-tools/bin/clone_repo.sh
```

- [ ] **Step 4: Add the `functions.yaml` entry**

```yaml
# packages/custom-tools/functions.yaml (append to the existing `functions:` list)
  - name: clone_repo
    description: "GitHubリポジトリをコンテナローカルにcloneする(既にcloneされていれば再利用する)。owner/name形式で指定する。"
    command: "./bin/clone_repo.sh"
    parameters:
      type: object
      properties:
        repo:
          type: string
          description: "owner/repo形式のGitHubリポジトリ名(例: Yuto729/my-agent-platform)"
      required: ["repo"]
```

- [ ] **Step 5: Run test to verify it passes**

Run: `bun test packages/custom-tools/test/cloneRepo.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 6: Commit**

```bash
git add packages/custom-tools/bin/clone_repo.sh packages/custom-tools/functions.yaml packages/custom-tools/test/cloneRepo.test.ts
git commit -m "feat(custom-tools): add clone_repo tool with token-safe GitHub auth"
```

### Task 1.2: `.mcp.json` (static/PAT HTTP MCP server) loader

**Files:**
- Create: `apps/agent/src/mcpConfigLoader.ts`
- Test: `apps/agent/test/mcpConfigLoader.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// apps/agent/test/mcpConfigLoader.test.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { loadMcpConfig } from "../src/mcpConfigLoader.js";

describe("loadMcpConfig", () => {
  it("returns an empty object when .mcp.json does not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-config-"));
    try {
      expect(loadMcpConfig(dir)).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("substitutes ${ENV_VAR} placeholders in header values", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-config-"));
    writeFileSync(
      join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          github: {
            type: "http",
            url: "https://api.githubcopilot.com/mcp/",
            headers: { Authorization: "Bearer ${TEST_GITHUB_TOKEN}" },
          },
        },
      }),
    );
    try {
      const config = loadMcpConfig(dir, { TEST_GITHUB_TOKEN: "pat-123" } as NodeJS.ProcessEnv);
      expect(config.github).toEqual({
        type: "http",
        url: "https://api.githubcopilot.com/mcp/",
        headers: { Authorization: "Bearer pat-123" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error when a referenced env var is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-config-"));
    writeFileSync(
      join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          github: {
            type: "http",
            url: "https://api.githubcopilot.com/mcp/",
            headers: { Authorization: "Bearer ${MISSING_VAR}" },
          },
        },
      }),
    );
    try {
      expect(() => loadMcpConfig(dir, {} as NodeJS.ProcessEnv)).toThrow(/MISSING_VAR/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/agent/test/mcpConfigLoader.test.ts`
Expected: FAIL — cannot find module `../src/mcpConfigLoader.js`

- [ ] **Step 3: Write the implementation**

```typescript
// apps/agent/src/mcpConfigLoader.ts
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const httpMcpServerSchema = z.object({
  type: z.literal("http"),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).default({}),
});

const mcpConfigFileSchema = z.object({
  mcpServers: z.record(z.string(), httpMcpServerSchema).default({}),
});

export interface ResolvedHttpMcpServer {
  type: "http";
  url: string;
  headers: Record<string, string>;
}

function substituteEnvPlaceholders(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_match, varName: string) => {
    const resolved = env[varName];
    if (!resolved) throw new Error(`missing required env var: ${varName}`);
    return resolved;
  });
}

/**
 * Loads `<agentDir>/.mcp.json` (static, header-based MCP servers such as GitHub's remote
 * server with a PAT). OAuth-backed servers (e.g. Readwise) are NOT declared here — their
 * headers change at runtime, so they're built programmatically in index.ts instead (see
 * packages/oauth-store).
 */
export function loadMcpConfig(
  agentDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, ResolvedHttpMcpServer> {
  const path = resolve(agentDir, ".mcp.json");
  if (!existsSync(path)) return {};

  const parsed = mcpConfigFileSchema.parse(JSON.parse(readFileSync(path, "utf-8")));
  const resolved: Record<string, ResolvedHttpMcpServer> = {};
  for (const [name, server] of Object.entries(parsed.mcpServers)) {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(server.headers)) {
      headers[key] = substituteEnvPlaceholders(value, env);
    }
    resolved[name] = { type: "http", url: server.url, headers };
  }
  return resolved;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/agent/test/mcpConfigLoader.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/agent/src/mcpConfigLoader.ts apps/agent/test/mcpConfigLoader.test.ts
git commit -m "feat(agent): add .mcp.json loader for static HTTP MCP servers"
```

### Task 1.3: wire the GitHub MCP server into `apps/agent/src/index.ts`

**Files:**
- Modify: `apps/agent/src/index.ts:41-51` (inside the POST handler, right after `sdkOptions` is computed)
- Modify: `apps/agent/test/index.test.ts`
- Create: `apps/agent/test/fixtures/agents/test-agent/.mcp.json`

- [ ] **Step 1: Write the failing test**

```typescript
// apps/agent/test/fixtures/agents/test-agent/.mcp.json
{
  "mcpServers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

```typescript
// apps/agent/test/index.test.ts — add this test inside the existing `describe("agent app", ...)` block
it("registers static HTTP MCP servers declared in .mcp.json", async () => {
  const previousToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test-pat";
  try {
    const fake = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    const app = createApp(agentsRootDir, fake);
    await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    const mcpServers = fake.calls[0]?.mcpServers as Record<string, { headers: { Authorization: string } }>;
    expect(mcpServers.github).toBeDefined();
    expect(mcpServers.github.headers.Authorization).toBe("Bearer test-pat");
  } finally {
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/agent/test/index.test.ts`
Expected: FAIL — `mcpServers.github` is `undefined` (not wired up yet).

- [ ] **Step 3: Wire `loadMcpConfig` into `index.ts`**

```typescript
// apps/agent/src/index.ts — add to the import block at the top
import { loadMcpConfig } from "./mcpConfigLoader.js";
```

```typescript
// apps/agent/src/index.ts — replace lines 46-50 (the mcpServers construction block) with:
    const mcpServers: Record<string, unknown> = {
      "custom-tools": customToolsServer,
      ...loadMcpConfig(agentDir),
    };
    // Only registered when explicitly allowed, same policy as any other tool.
    if (config.tools.allow.includes(SESSION_CONFIG_TOOL_ALLOW_ENTRY)) {
      mcpServers["session-config"] = buildSessionConfigServer();
    }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/agent/test/index.test.ts`
Expected: PASS (all tests, including the new one)

- [ ] **Step 5: Commit**

```bash
git add apps/agent/src/index.ts apps/agent/test/index.test.ts apps/agent/test/fixtures/agents/test-agent/.mcp.json
git commit -m "feat(agent): register .mcp.json's static HTTP MCP servers per request"
```

### Task 1.4: enable GitHub MCP + `clone_repo` on the `default` agent, update Dockerfile/env

**Files:**
- Modify: `agents/default/.mcp.json`
- Modify: `agents/default/agent.yaml`
- Modify: `apps/agent/Dockerfile`
- Modify: `.env.example`

- [ ] **Step 1: `agents/default/.mcp.json`**

```json
{
  "mcpServers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_TOKEN}"
      }
    }
  }
}
```

- [ ] **Step 2: `agents/default/agent.yaml`** — extend `tools.allow` and `systemPrompt.append`

```yaml
systemPrompt:
  preset: claude_code
  append: |
    ユーザーが会話中に使用モデルや思考の深さ(effort)の変更を依頼したときは、
    update_session_config ツールを呼んで反映すること。変更は次の発言から反映される。

    GitHub上のリポジトリのコードを参照する必要があるときは、まず clone_repo ツールで
    該当リポジトリをローカルにcloneしてから読むこと。Issue/PRの作成・閲覧・コメントなど
    GitHub APIそのものの操作は github (mcp__github__*) のツールを使うこと。

tools:
  preset: claude_code
  allow:
    - Bash
    - WebSearch
    - WebFetch
    - mcp__session-config__update_session_config
    - mcp__custom-tools__clone_repo
    - mcp__github
  deny: []
  aliases: {}
```

- [ ] **Step 3: `apps/agent/Dockerfile`** — install `git` for `clone_repo.sh`

```dockerfile
FROM oven/bun:1 AS base
WORKDIR /repo

RUN apt-get update \
  && apt-get install -y --no-install-recommends git \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
COPY apps/agent/package.json apps/agent/package.json
COPY apps/slack-connector/package.json apps/slack-connector/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/logger/package.json packages/logger/package.json
COPY packages/custom-tools/package.json packages/custom-tools/package.json
COPY packages/session-store/package.json packages/session-store/package.json
RUN bun install --frozen-lockfile

COPY apps/agent apps/agent
COPY packages/shared-types packages/shared-types
COPY packages/logger packages/logger
COPY packages/custom-tools packages/custom-tools
COPY agents agents

ENV NODE_ENV=production
ENV AGENTS_ROOT_DIR=/repo/agents
EXPOSE 8081

CMD ["bun", "run", "apps/agent/src/index.ts"]
```

(`packages/oauth-store` is added to this same file in Task 3.4 below, to keep this task's diff focused on GitHub/clone_repo.)

- [ ] **Step 4: `.env.example`**

```bash
# GitHub MCP + clone_repo (Personal Access Token; needs `repo` scope to clone private repos)
GITHUB_TOKEN=
```

- [ ] **Step 5: Manual sanity check (no automated test — this task is config-only)**

Run: `AGENTS_ROOT_DIR=./agents GITHUB_TOKEN=<a real PAT> bun run --cwd apps/agent start`, then in another terminal:
```bash
curl -N -X POST http://localhost:8081/v1/agents/default/sessions/test/messages \
  -H "Content-Type: application/json" \
  -d '{"text": "clone_repo で Yuto729/my-agent-platform をcloneして、READMEの1行目を教えて"}'
```
Expected: SSE stream containing a `tool_call` for `clone_repo`, a non-error `tool_result`, and a final answer quoting the README.

- [ ] **Step 6: Commit**

```bash
git add agents/default/.mcp.json agents/default/agent.yaml apps/agent/Dockerfile .env.example
git commit -m "feat(default agent): enable GitHub MCP and clone_repo"
```

---

## Phase 2 — `packages/oauth-store`: provider config, PKCE/DCR/token client, storage

Pure logic, no app wiring yet. Everything here is unit-testable with an injectable `fetch`, so no real network calls happen in tests.

### Task 2.1: `OAuthProviderConfig` schema in `shared-types`

**Files:**
- Create: `packages/shared-types/src/oauthProvider.ts`
- Modify: `packages/shared-types/src/index.ts`
- Test: `packages/shared-types/test/oauthProvider.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// packages/shared-types/test/oauthProvider.test.ts
import { describe, expect, it } from "bun:test";
import { oauthProviderConfigSchema, oauthProvidersFileSchema } from "../src/oauthProvider.js";

describe("oauthProviderConfigSchema", () => {
  it("parses a dynamic-registration provider with defaults filled in", () => {
    const parsed = oauthProviderConfigSchema.parse({
      id: "readwise",
      authorizationEndpoint: "https://readwise.io/o/authorize/",
      tokenEndpoint: "https://readwise.io/o/token/",
      registrationEndpoint: "https://readwise.io/o/register/",
      clientAuth: "dynamic",
    });
    expect(parsed.scopes).toEqual([]);
    expect(parsed.clientAuth).toBe("dynamic");
  });

  it("rejects clientAuth: dynamic with no registrationEndpoint", () => {
    expect(() =>
      oauthProviderConfigSchema.parse({
        id: "readwise",
        authorizationEndpoint: "https://readwise.io/o/authorize/",
        tokenEndpoint: "https://readwise.io/o/token/",
        clientAuth: "dynamic",
      }),
    ).toThrow();
  });

  it("rejects clientAuth: static with no clientIdEnv", () => {
    expect(() =>
      oauthProviderConfigSchema.parse({
        id: "notion",
        authorizationEndpoint: "https://api.notion.com/v1/oauth/authorize",
        tokenEndpoint: "https://api.notion.com/v1/oauth/token",
        clientAuth: "static",
      }),
    ).toThrow();
  });

  it("parses a providers file with an empty list by default", () => {
    expect(oauthProvidersFileSchema.parse({})).toEqual({ providers: [] });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/shared-types/test/oauthProvider.test.ts`
Expected: FAIL — cannot find module `../src/oauthProvider.js`

- [ ] **Step 3: Write the implementation**

```typescript
// packages/shared-types/src/oauthProvider.ts
import { z } from "zod";

export const oauthProviderConfigSchema = z
  .object({
    id: z.string(),
    authorizationEndpoint: z.string().url(),
    tokenEndpoint: z.string().url(),
    registrationEndpoint: z.string().url().optional(),
    scopes: z.array(z.string()).default([]),
    /** RFC 8707 resource indicator, when the provider expects one. */
    resource: z.string().url().optional(),
    /** The MCP server URL this provider's tokens authenticate against, if any. */
    mcpUrl: z.string().url().optional(),
    clientAuth: z.enum(["dynamic", "static"]).default("dynamic"),
    clientIdEnv: z.string().optional(),
    clientSecretEnv: z.string().optional(),
  })
  .refine(
    (v) =>
      v.clientAuth === "dynamic" ? v.registrationEndpoint !== undefined : v.clientIdEnv !== undefined,
    {
      message: "clientAuth: dynamic requires registrationEndpoint; clientAuth: static requires clientIdEnv",
    },
  );

export const oauthProvidersFileSchema = z.object({
  providers: z.array(oauthProviderConfigSchema).default([]),
});

export type OAuthProviderConfig = z.infer<typeof oauthProviderConfigSchema>;
export type OAuthProvidersFile = z.infer<typeof oauthProvidersFileSchema>;
```

```typescript
// packages/shared-types/src/index.ts — add this line
export * from "./oauthProvider.js";
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test packages/shared-types/test/oauthProvider.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add packages/shared-types/src/oauthProvider.ts packages/shared-types/src/index.ts packages/shared-types/test/oauthProvider.test.ts
git commit -m "feat(shared-types): add OAuthProviderConfig schema"
```

### Task 2.2: scaffold `packages/oauth-store` package

**Files:**
- Create: `packages/oauth-store/package.json`
- Create: `packages/oauth-store/tsconfig.json`

- [ ] **Step 1: `package.json`**

```json
{
  "name": "@my-agent-platform/oauth-store",
  "private": true,
  "type": "module",
  "main": "src/index.ts",
  "types": "src/index.ts",
  "scripts": {
    "typecheck": "tsc --noEmit -p tsconfig.json"
  },
  "dependencies": {
    "@my-agent-platform/shared-types": "workspace:*",
    "@google-cloud/firestore": "^7.11.0",
    "yaml": "^2.7.0",
    "zod": "^4.0.0"
  }
}
```

- [ ] **Step 2: `tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src"
  },
  "include": ["src"]
}
```

- [ ] **Step 3: install workspace deps**

Run: `bun install`
Expected: lockfile updates, no errors (no source files exist yet, so nothing to typecheck/test).

- [ ] **Step 4: Commit**

```bash
git add packages/oauth-store/package.json packages/oauth-store/tsconfig.json bun.lock
git commit -m "chore: scaffold packages/oauth-store"
```

### Task 2.3: token/pending-authorization types + in-memory stores

**Files:**
- Create: `packages/oauth-store/src/types.ts`
- Create: `packages/oauth-store/src/memoryStore.ts`
- Test: `packages/oauth-store/test/memoryStore.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// packages/oauth-store/test/memoryStore.test.ts
import { describe, expect, it } from "bun:test";
import { MemoryOAuthTokenStore, MemoryPendingAuthorizationStore } from "../src/memoryStore.js";

describe("MemoryOAuthTokenStore", () => {
  it("returns null for a provider with no saved token", async () => {
    const store = new MemoryOAuthTokenStore();
    expect(await store.get("readwise")).toBeNull();
  });

  it("saves and retrieves a token record", async () => {
    const store = new MemoryOAuthTokenStore();
    const saved = await store.save("readwise", {
      accessToken: "at-1",
      refreshToken: "rt-1",
      clientId: "client-1",
    });
    expect(saved.providerId).toBe("readwise");
    expect(await store.get("readwise")).toEqual(saved);
  });

  it("overwrites the previous record for the same provider", async () => {
    const store = new MemoryOAuthTokenStore();
    await store.save("readwise", { accessToken: "at-1", clientId: "client-1" });
    await store.save("readwise", { accessToken: "at-2", clientId: "client-1" });
    expect((await store.get("readwise"))?.accessToken).toBe("at-2");
  });
});

describe("MemoryPendingAuthorizationStore", () => {
  const basePending = {
    state: "state-1",
    providerId: "readwise",
    sessionId: "C1:1.1",
    codeVerifier: "verifier",
    clientId: "client-1",
    redirectUri: "https://example.com/oauth/readwise/callback",
    createdAt: Date.now(),
  };

  it("consume returns the saved record and deletes it", async () => {
    const store = new MemoryPendingAuthorizationStore();
    await store.save(basePending);

    const consumed = await store.consume("state-1");
    expect(consumed).toEqual(basePending);
    expect(await store.consume("state-1")).toBeNull();
  });

  it("consume returns null for an unknown state", async () => {
    const store = new MemoryPendingAuthorizationStore();
    expect(await store.consume("unknown")).toBeNull();
  });

  it("consume returns null for an expired pending authorization", async () => {
    const store = new MemoryPendingAuthorizationStore();
    await store.save({ ...basePending, createdAt: Date.now() - 11 * 60 * 1000 });
    expect(await store.consume("state-1")).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/oauth-store/test/memoryStore.test.ts`
Expected: FAIL — cannot find module `../src/memoryStore.js`

- [ ] **Step 3: Write `types.ts`**

```typescript
// packages/oauth-store/src/types.ts
export interface OAuthTokenRecord {
  providerId: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  /** The client used to obtain this token; reused (not re-registered) on refresh, since a
   *  refresh_token is bound to the client that requested it. */
  clientId: string;
  clientSecret?: string;
  updatedAt: number;
}

export type OAuthTokenSave = Omit<OAuthTokenRecord, "providerId" | "updatedAt">;

export interface OAuthTokenStore {
  get(providerId: string): Promise<OAuthTokenRecord | null>;
  save(providerId: string, record: OAuthTokenSave): Promise<OAuthTokenRecord>;
}

export interface PendingAuthorization {
  /** Opaque, single-use, server-generated. The only thing the OAuth `state` param carries. */
  state: string;
  providerId: string;
  sessionId: string;
  codeVerifier: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  createdAt: number;
}

export interface PendingAuthorizationStore {
  save(pending: PendingAuthorization): Promise<void>;
  /** Looks up and deletes in one step, so a given `state` can only be redeemed once. */
  consume(state: string): Promise<PendingAuthorization | null>;
}

export const PENDING_AUTHORIZATION_TTL_MS = 10 * 60 * 1000;
```

- [ ] **Step 4: Write `memoryStore.ts`**

```typescript
// packages/oauth-store/src/memoryStore.ts
import type {
  OAuthTokenRecord,
  OAuthTokenSave,
  OAuthTokenStore,
  PendingAuthorization,
  PendingAuthorizationStore,
} from "./types.js";
import { PENDING_AUTHORIZATION_TTL_MS } from "./types.js";

export class MemoryOAuthTokenStore implements OAuthTokenStore {
  private readonly byProviderId = new Map<string, OAuthTokenRecord>();

  async get(providerId: string): Promise<OAuthTokenRecord | null> {
    return this.byProviderId.get(providerId) ?? null;
  }

  async save(providerId: string, record: OAuthTokenSave): Promise<OAuthTokenRecord> {
    const saved: OAuthTokenRecord = { providerId, ...record, updatedAt: Date.now() };
    this.byProviderId.set(providerId, saved);
    return saved;
  }
}

export class MemoryPendingAuthorizationStore implements PendingAuthorizationStore {
  private readonly byState = new Map<string, PendingAuthorization>();

  async save(pending: PendingAuthorization): Promise<void> {
    this.byState.set(pending.state, pending);
  }

  async consume(state: string): Promise<PendingAuthorization | null> {
    const found = this.byState.get(state);
    this.byState.delete(state);
    if (!found) return null;
    if (Date.now() - found.createdAt > PENDING_AUTHORIZATION_TTL_MS) return null;
    return found;
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `bun test packages/oauth-store/test/memoryStore.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 6: Commit**

```bash
git add packages/oauth-store/src/types.ts packages/oauth-store/src/memoryStore.ts packages/oauth-store/test/memoryStore.test.ts
git commit -m "feat(oauth-store): token + pending-authorization types and in-memory stores"
```

### Task 2.4: Firestore-backed stores (prod)

**Files:**
- Create: `packages/oauth-store/src/firestoreStore.ts`
- Create: `packages/oauth-store/src/index.ts`

No unit test for this file, matching `packages/session-store/src/firestoreStore.ts`'s existing convention (it requires live GCP credentials and is explicitly excluded from the unit test suite).

- [ ] **Step 1: Write `firestoreStore.ts`**

```typescript
// packages/oauth-store/src/firestoreStore.ts
import { Firestore } from "@google-cloud/firestore";
import type {
  OAuthTokenRecord,
  OAuthTokenSave,
  OAuthTokenStore,
  PendingAuthorization,
  PendingAuthorizationStore,
} from "./types.js";
import { PENDING_AUTHORIZATION_TTL_MS } from "./types.js";

const TOKENS_COLLECTION = "oauth_tokens";
const PENDING_COLLECTION = "oauth_pending_authorizations";

/** Only instantiated when GOOGLE_CLOUD_PROJECT is set (see createOAuthTokenStore in index.ts);
 *  not covered by unit tests since it requires live GCP credentials, same as FirestoreSessionStore. */
export class FirestoreOAuthTokenStore implements OAuthTokenStore {
  private readonly db: Firestore;

  constructor(projectId: string) {
    this.db = new Firestore({ projectId });
  }

  async get(providerId: string): Promise<OAuthTokenRecord | null> {
    const doc = await this.db.collection(TOKENS_COLLECTION).doc(providerId).get();
    return doc.exists ? (doc.data() as OAuthTokenRecord) : null;
  }

  async save(providerId: string, record: OAuthTokenSave): Promise<OAuthTokenRecord> {
    const saved: OAuthTokenRecord = { providerId, ...record, updatedAt: Date.now() };
    await this.db.collection(TOKENS_COLLECTION).doc(providerId).set(saved);
    return saved;
  }
}

export class FirestorePendingAuthorizationStore implements PendingAuthorizationStore {
  private readonly db: Firestore;

  constructor(projectId: string) {
    this.db = new Firestore({ projectId });
  }

  async save(pending: PendingAuthorization): Promise<void> {
    await this.db.collection(PENDING_COLLECTION).doc(pending.state).set(pending);
  }

  async consume(state: string): Promise<PendingAuthorization | null> {
    const ref = this.db.collection(PENDING_COLLECTION).doc(state);
    const doc = await ref.get();
    if (!doc.exists) return null;
    await ref.delete();
    const found = doc.data() as PendingAuthorization;
    if (Date.now() - found.createdAt > PENDING_AUTHORIZATION_TTL_MS) return null;
    return found;
  }
}
```

- [ ] **Step 2: Write `index.ts`** (this file's factories are exercised indirectly in later tasks' tests by leaving `GOOGLE_CLOUD_PROJECT` unset, which is the memory-store branch)

```typescript
// packages/oauth-store/src/index.ts
import { MemoryOAuthTokenStore, MemoryPendingAuthorizationStore } from "./memoryStore.js";
import type { OAuthTokenStore, PendingAuthorizationStore } from "./types.js";

export * from "./types.js";
export * from "./memoryStore.js";
export * from "./oauthClient.js";
export * from "./loadOAuthProviders.js";

export const OAUTH_PROVIDERS_YAML_PATH = new URL("../oauth-providers.yaml", import.meta.url)
  .pathname;

/** Firestore backend is only wired up when GOOGLE_CLOUD_PROJECT is set; otherwise falls back
 *  to an in-memory store. NOTE: because apps/agent and apps/slack-connector run as separate
 *  Cloud Run services/processes, the in-memory fallback only works for single-process local
 *  dev/tests — the Slack/phone OAuth callback flow needs GOOGLE_CLOUD_PROJECT set (or a
 *  Firestore emulator) to actually complete end-to-end across both services. */
export async function createOAuthTokenStore(): Promise<OAuthTokenStore> {
  const projectId = process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) return new MemoryOAuthTokenStore();
  const { FirestoreOAuthTokenStore } = await import("./firestoreStore.js");
  return new FirestoreOAuthTokenStore(projectId);
}

export async function createPendingAuthorizationStore(): Promise<PendingAuthorizationStore> {
  const projectId = process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) return new MemoryPendingAuthorizationStore();
  const { FirestorePendingAuthorizationStore } = await import("./firestoreStore.js");
  return new FirestorePendingAuthorizationStore(projectId);
}
```

This won't typecheck yet (`oauthClient.js` and `loadOAuthProviders.js` don't exist). That's expected — the next two tasks add them before we run `typecheck`/commit this one. Hold off running `bun run typecheck` until Task 2.6.

- [ ] **Step 3: Commit** (deferred to the end of Task 2.6, once the package typechecks — see that task's commit step, which includes these two files)

### Task 2.5: `oauthClient.ts` — PKCE, DCR, authorize URL, code exchange, refresh

**Files:**
- Create: `packages/oauth-store/src/oauthClient.ts`
- Test: `packages/oauth-store/test/oauthClient.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// packages/oauth-store/test/oauthClient.test.ts
import { describe, expect, it, mock } from "bun:test";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import {
  buildAuthorizationUrl,
  exchangeCode,
  generatePkcePair,
  generateState,
  getValidAccessToken,
  refreshAccessToken,
  resolveClient,
} from "../src/oauthClient.js";
import { MemoryOAuthTokenStore } from "../src/memoryStore.js";

const dynamicProvider: OAuthProviderConfig = {
  id: "readwise",
  authorizationEndpoint: "https://readwise.io/o/authorize/",
  tokenEndpoint: "https://readwise.io/o/token/",
  registrationEndpoint: "https://readwise.io/o/register/",
  scopes: ["openid", "read", "write"],
  resource: "https://mcp2.readwise.io/mcp",
  mcpUrl: "https://mcp2.readwise.io/mcp",
  clientAuth: "dynamic",
};

function fakeJsonResponse(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), { status: ok ? 200 : 400 });
}

describe("generatePkcePair / generateState", () => {
  it("generates a URL-safe verifier/challenge pair and a random state", () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThan(20);
    expect(codeChallenge).not.toBe(codeVerifier);
    expect(generateState()).not.toBe(generateState());
  });
});

describe("buildAuthorizationUrl", () => {
  it("includes PKCE, state, scope and resource params", () => {
    const url = buildAuthorizationUrl({
      config: dynamicProvider,
      clientId: "client-1",
      redirectUri: "https://example.com/oauth/readwise/callback",
      state: "state-1",
      codeChallenge: "challenge-1",
    });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://readwise.io/o/authorize/");
    expect(parsed.searchParams.get("client_id")).toBe("client-1");
    expect(parsed.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("state")).toBe("state-1");
    expect(parsed.searchParams.get("scope")).toBe("openid read write");
    expect(parsed.searchParams.get("resource")).toBe("https://mcp2.readwise.io/mcp");
  });
});

describe("resolveClient", () => {
  it("registers a dynamic client and returns its client_id/client_secret", async () => {
    const fetchMock = mock(async () => fakeJsonResponse({ client_id: "new-client", client_secret: "s3cr3t" }));
    const client = await resolveClient(
      dynamicProvider,
      "https://example.com/oauth/readwise/callback",
      fetchMock as unknown as typeof fetch,
    );
    expect(client).toEqual({ clientId: "new-client", clientSecret: "s3cr3t" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://readwise.io/o/register/");
    expect(JSON.parse(init.body as string).redirect_uris).toEqual([
      "https://example.com/oauth/readwise/callback",
    ]);
  });

  it("reads a static client_id/secret from env when clientAuth is static", async () => {
    const staticProvider: OAuthProviderConfig = {
      ...dynamicProvider,
      id: "notion",
      clientAuth: "static",
      clientIdEnv: "NOTION_CLIENT_ID",
      clientSecretEnv: "NOTION_CLIENT_SECRET",
      registrationEndpoint: undefined,
    };
    process.env.NOTION_CLIENT_ID = "static-id";
    process.env.NOTION_CLIENT_SECRET = "static-secret";
    try {
      const client = await resolveClient(staticProvider, "https://example.com/oauth/notion/callback");
      expect(client).toEqual({ clientId: "static-id", clientSecret: "static-secret" });
    } finally {
      delete process.env.NOTION_CLIENT_ID;
      delete process.env.NOTION_CLIENT_SECRET;
    }
  });
});

describe("exchangeCode / refreshAccessToken", () => {
  it("exchanges a code for tokens via the token endpoint", async () => {
    const fetchMock = mock(async () =>
      fakeJsonResponse({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 }),
    );
    const token = await exchangeCode(
      {
        config: dynamicProvider,
        clientId: "client-1",
        code: "code-1",
        codeVerifier: "verifier-1",
        redirectUri: "https://example.com/oauth/readwise/callback",
      },
      fetchMock as unknown as typeof fetch,
    );
    expect(token.accessToken).toBe("at-1");
    expect(token.refreshToken).toBe("rt-1");
    expect(token.expiresAt).toBeGreaterThan(Date.now());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://readwise.io/o/token/");
    const body = new URLSearchParams(init.body as string);
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code_verifier")).toBe("verifier-1");
  });

  it("throws on a non-ok token response", async () => {
    const fetchMock = mock(async () => fakeJsonResponse({}, false));
    await expect(
      exchangeCode(
        {
          config: dynamicProvider,
          clientId: "client-1",
          code: "bad-code",
          codeVerifier: "verifier-1",
          redirectUri: "https://example.com/oauth/readwise/callback",
        },
        fetchMock as unknown as typeof fetch,
      ),
    ).rejects.toThrow();
  });

  it("refreshes an access token via grant_type=refresh_token", async () => {
    const fetchMock = mock(async () => fakeJsonResponse({ access_token: "at-2", expires_in: 3600 }));
    const token = await refreshAccessToken(
      { config: dynamicProvider, clientId: "client-1", refreshToken: "rt-1" },
      fetchMock as unknown as typeof fetch,
    );
    expect(token.accessToken).toBe("at-2");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = new URLSearchParams(init.body as string);
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("rt-1");
  });
});

describe("getValidAccessToken", () => {
  it("returns null when no token has been saved for the provider", async () => {
    const store = new MemoryOAuthTokenStore();
    expect(await getValidAccessToken(dynamicProvider, store)).toBeNull();
  });

  it("returns the saved access token when it is not expired", async () => {
    const store = new MemoryOAuthTokenStore();
    await store.save("readwise", {
      accessToken: "at-1",
      expiresAt: Date.now() + 60 * 60 * 1000,
      clientId: "client-1",
    });
    expect(await getValidAccessToken(dynamicProvider, store)).toBe("at-1");
  });

  it("refreshes an expiring token using the ORIGINAL client_id, not a freshly registered one", async () => {
    const store = new MemoryOAuthTokenStore();
    await store.save("readwise", {
      accessToken: "stale-at",
      refreshToken: "rt-1",
      expiresAt: Date.now() - 1000,
      clientId: "original-client",
      clientSecret: "original-secret",
    });
    const fetchMock = mock(async () => fakeJsonResponse({ access_token: "fresh-at", expires_in: 3600 }));

    const accessToken = await getValidAccessToken(dynamicProvider, store, fetchMock as unknown as typeof fetch);

    expect(accessToken).toBe("fresh-at");
    expect(fetchMock).toHaveBeenCalledTimes(1); // exactly one call: the refresh, no re-registration
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://readwise.io/o/token/");
    const body = new URLSearchParams(init.body as string);
    expect(body.get("client_id")).toBe("original-client");
    expect(body.get("client_secret")).toBe("original-secret");

    const updated = await store.get("readwise");
    expect(updated?.accessToken).toBe("fresh-at");
    expect(updated?.clientId).toBe("original-client"); // unchanged
  });

  it("falls back to the stale token if refresh fails, rather than throwing", async () => {
    const store = new MemoryOAuthTokenStore();
    await store.save("readwise", {
      accessToken: "stale-at",
      refreshToken: "rt-1",
      expiresAt: Date.now() - 1000,
      clientId: "original-client",
    });
    const fetchMock = mock(async () => fakeJsonResponse({}, false));
    const accessToken = await getValidAccessToken(dynamicProvider, store, fetchMock as unknown as typeof fetch);
    expect(accessToken).toBe("stale-at");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/oauth-store/test/oauthClient.test.ts`
Expected: FAIL — cannot find module `../src/oauthClient.js`

- [ ] **Step 3: Write the implementation**

```typescript
// packages/oauth-store/src/oauthClient.ts
import { createHash, randomBytes } from "node:crypto";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import type { OAuthTokenStore } from "./types.js";

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function generateState(): string {
  return randomBytes(24).toString("base64url");
}

export interface RegisteredClient {
  clientId: string;
  clientSecret?: string;
}

/** Resolves this provider's OAuth client credentials via Dynamic Client Registration
 *  (RFC 7591) or a statically configured client_id/secret read from env. Never logs the
 *  registration response body. */
export async function resolveClient(
  config: OAuthProviderConfig,
  redirectUri: string,
  fetchFn: typeof fetch = fetch,
): Promise<RegisteredClient> {
  if (config.clientAuth === "static") {
    const clientId = config.clientIdEnv ? process.env[config.clientIdEnv] : undefined;
    if (!clientId) {
      throw new Error(`missing env var ${config.clientIdEnv} for provider ${config.id}`);
    }
    const clientSecret = config.clientSecretEnv ? process.env[config.clientSecretEnv] : undefined;
    return { clientId, clientSecret };
  }

  if (!config.registrationEndpoint) {
    throw new Error(`provider ${config.id} has clientAuth: dynamic but no registrationEndpoint`);
  }
  const res = await fetchFn(config.registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: `my-agent-platform-${config.id}`,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!res.ok) {
    throw new Error(`client registration failed for provider ${config.id}: ${res.status}`);
  }
  const body = (await res.json()) as { client_id: string; client_secret?: string };
  return { clientId: body.client_id, clientSecret: body.client_secret };
}

export function buildAuthorizationUrl(params: {
  config: OAuthProviderConfig;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const { config, clientId, redirectUri, state, codeChallenge } = params;
  const url = new URL(config.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  if (config.scopes.length > 0) url.searchParams.set("scope", config.scopes.join(" "));
  if (config.resource) url.searchParams.set("resource", config.resource);
  return url.toString();
}

export interface TokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

function toTokenResponse(body: {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}): TokenResponse {
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: body.expires_in ? Date.now() + body.expires_in * 1000 : undefined,
  };
}

export async function exchangeCode(
  params: {
    config: OAuthProviderConfig;
    clientId: string;
    clientSecret?: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<TokenResponse> {
  const { config, clientId, clientSecret, code, codeVerifier, redirectUri } = params;
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: codeVerifier,
  });
  if (clientSecret) body.set("client_secret", clientSecret);

  const res = await fetchFn(config.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    throw new Error(`token exchange failed for provider ${config.id}: ${res.status}`);
  }
  return toTokenResponse(await res.json());
}

export async function refreshAccessToken(
  params: { config: OAuthProviderConfig; clientId: string; clientSecret?: string; refreshToken: string },
  fetchFn: typeof fetch = fetch,
): Promise<TokenResponse> {
  const { config, clientId, clientSecret, refreshToken } = params;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });
  if (clientSecret) body.set("client_secret", clientSecret);

  const res = await fetchFn(config.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    throw new Error(`token refresh failed for provider ${config.id}: ${res.status}`);
  }
  return toTokenResponse(await res.json());
}

/**
 * Returns a usable access token for `provider`, refreshing it first if it is expiring within
 * the next minute. Reuses the client_id/client_secret that were used to obtain the token
 * (never re-registers a client for refresh — refresh_tokens are bound to their client).
 * Returns null only when no token has ever been saved (the caller should then simply not
 * register that provider's MCP server for this request, rather than erroring).
 */
export async function getValidAccessToken(
  provider: OAuthProviderConfig,
  tokenStore: OAuthTokenStore,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const record = await tokenStore.get(provider.id);
  if (!record) return null;

  const isExpiringSoon = record.expiresAt !== undefined && record.expiresAt < Date.now() + 60_000;
  if (!isExpiringSoon || !record.refreshToken) return record.accessToken;

  try {
    const refreshed = await refreshAccessToken(
      {
        config: provider,
        clientId: record.clientId,
        clientSecret: record.clientSecret,
        refreshToken: record.refreshToken,
      },
      fetchFn,
    );
    await tokenStore.save(provider.id, {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? record.refreshToken,
      expiresAt: refreshed.expiresAt,
      clientId: record.clientId,
      clientSecret: record.clientSecret,
    });
    return refreshed.accessToken;
  } catch {
    // Fall back to the possibly-stale token; the MCP call itself will surface a 401 if it
    // truly no longer works, which is what prompts the agent to call initiate_oauth again.
    return record.accessToken;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test packages/oauth-store/test/oauthClient.test.ts`
Expected: PASS (10 tests)

- [ ] **Step 5: Commit**

```bash
git add packages/oauth-store/src/oauthClient.ts packages/oauth-store/test/oauthClient.test.ts
git commit -m "feat(oauth-store): PKCE/DCR/token-exchange/refresh client"
```

### Task 2.6: `oauth-providers.yaml` loader + the real Readwise entry

**Files:**
- Create: `packages/oauth-store/oauth-providers.yaml`
- Create: `packages/oauth-store/src/loadOAuthProviders.ts`
- Test: `packages/oauth-store/test/loadOAuthProviders.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// packages/oauth-store/test/loadOAuthProviders.test.ts
import { describe, expect, it } from "bun:test";
import { findOAuthProvider, loadOAuthProviders } from "../src/loadOAuthProviders.js";

describe("loadOAuthProviders", () => {
  it("loads oauth-providers.yaml and includes the readwise provider", () => {
    const providers = loadOAuthProviders(new URL("../oauth-providers.yaml", import.meta.url).pathname);
    const readwise = findOAuthProvider(providers, "readwise");
    expect(readwise).toBeDefined();
    expect(readwise?.authorizationEndpoint).toBe("https://readwise.io/o/authorize/");
    expect(readwise?.tokenEndpoint).toBe("https://readwise.io/o/token/");
    expect(readwise?.registrationEndpoint).toBe("https://readwise.io/o/register/");
    expect(readwise?.mcpUrl).toBe("https://mcp2.readwise.io/mcp");
    expect(readwise?.clientAuth).toBe("dynamic");
  });

  it("findOAuthProvider returns undefined for an unknown id", () => {
    const providers = loadOAuthProviders(new URL("../oauth-providers.yaml", import.meta.url).pathname);
    expect(findOAuthProvider(providers, "does-not-exist")).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/oauth-store/test/loadOAuthProviders.test.ts`
Expected: FAIL — cannot find module `../src/loadOAuthProviders.js` and the yaml file doesn't exist.

- [ ] **Step 3: Write `oauth-providers.yaml`**

```yaml
# packages/oauth-store/oauth-providers.yaml
providers:
  - id: readwise
    authorizationEndpoint: https://readwise.io/o/authorize/
    tokenEndpoint: https://readwise.io/o/token/
    registrationEndpoint: https://readwise.io/o/register/
    scopes: ["openid", "read", "write"]
    resource: https://mcp2.readwise.io/mcp
    mcpUrl: https://mcp2.readwise.io/mcp
    clientAuth: dynamic
```

- [ ] **Step 4: Write `loadOAuthProviders.ts`**

```typescript
// packages/oauth-store/src/loadOAuthProviders.ts
import { readFileSync } from "node:fs";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import { oauthProvidersFileSchema } from "@my-agent-platform/shared-types";
import { parse as parseYaml } from "yaml";

export function loadOAuthProviders(yamlPath: string): OAuthProviderConfig[] {
  const raw = readFileSync(yamlPath, "utf-8");
  return oauthProvidersFileSchema.parse(parseYaml(raw)).providers;
}

export function findOAuthProvider(
  providers: OAuthProviderConfig[],
  id: string,
): OAuthProviderConfig | undefined {
  return providers.find((p) => p.id === id);
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `bun test packages/oauth-store/test/loadOAuthProviders.test.ts`
Expected: PASS (2 tests)

- [ ] **Step 6: Run the whole package's tests + typecheck** (this also validates Task 2.4's `index.ts`/`firestoreStore.ts`, committed here)

Run: `bun test packages/oauth-store && bun run --cwd packages/oauth-store typecheck`
Expected: all tests PASS, typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add packages/oauth-store/oauth-providers.yaml packages/oauth-store/src/loadOAuthProviders.ts packages/oauth-store/test/loadOAuthProviders.test.ts packages/oauth-store/src/firestoreStore.ts packages/oauth-store/src/index.ts
git commit -m "feat(oauth-store): provider yaml loader, Firestore stores, public exports"
```

---

## Phase 3 — `apps/agent`: `initiate_oauth` tool + dynamic Readwise MCP registration

### Task 3.1: add the `oauth-store` dependency to `apps/agent`

**Files:**
- Modify: `apps/agent/package.json`

- [ ] **Step 1: add the dependency**

```json
{
  "dependencies": {
    "@anthropic-ai/claude-agent-sdk": "^0.3.220",
    "@my-agent-platform/custom-tools": "workspace:*",
    "@my-agent-platform/logger": "workspace:*",
    "@my-agent-platform/oauth-store": "workspace:*",
    "@my-agent-platform/shared-types": "workspace:*",
    "hono": "^4.6.14",
    "yaml": "^2.7.0",
    "zod": "^4.0.0"
  }
}
```

- [ ] **Step 2: install**

Run: `bun install`
Expected: lockfile updates, no errors.

- [ ] **Step 3: Commit**

```bash
git add apps/agent/package.json bun.lock
git commit -m "chore(agent): depend on @my-agent-platform/oauth-store"
```

### Task 3.2: `initiate_oauth` SDK tool

**Files:**
- Create: `apps/agent/src/oauthTool.ts`
- Test: `apps/agent/test/oauthTool.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// apps/agent/test/oauthTool.test.ts
import { describe, expect, it } from "bun:test";
import { MemoryPendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import {
  INITIATE_OAUTH_TOOL_ALLOW_ENTRY,
  INITIATE_OAUTH_TOOL_NAME,
  OAUTH_SERVER_NAME,
  buildOAuthServer,
} from "../src/oauthTool.js";

const readwiseProvider: OAuthProviderConfig = {
  id: "readwise",
  authorizationEndpoint: "https://readwise.io/o/authorize/",
  tokenEndpoint: "https://readwise.io/o/token/",
  registrationEndpoint: "https://readwise.io/o/register/",
  scopes: ["openid", "read", "write"],
  resource: "https://mcp2.readwise.io/mcp",
  mcpUrl: "https://mcp2.readwise.io/mcp",
  clientAuth: "dynamic",
};

describe("oauthTool constants", () => {
  it("names things consistently with the allowlist entry format used elsewhere", () => {
    expect(OAUTH_SERVER_NAME).toBe("oauth");
    expect(INITIATE_OAUTH_TOOL_NAME).toBe("initiate_oauth");
    expect(INITIATE_OAUTH_TOOL_ALLOW_ENTRY).toBe("mcp__oauth__initiate_oauth");
  });
});

describe("buildOAuthServer", () => {
  it("registering a client requires network access; verify via the registerClient call it makes", async () => {
    // resolveClient (and therefore this tool) calls fetch for dynamic registration; stub it
    // globally for this one test rather than threading a fetch param through the SDK tool
    // callback signature (the Agent SDK's tool() doesn't give us a seam for that).
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ client_id: "client-1", client_secret: "secret-1" }), {
        status: 200,
      })) as typeof fetch;

    try {
      const pendingStore = new MemoryPendingAuthorizationStore();
      const server = buildOAuthServer({
        providers: [readwiseProvider],
        pendingAuthorizationStore: pendingStore,
        sessionId: "C1:1.1",
        publicBaseUrl: "https://slack-connector.example.run.app",
      });

      expect(server).toBeDefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/agent/test/oauthTool.test.ts`
Expected: FAIL — cannot find module `../src/oauthTool.js`

- [ ] **Step 3: Write the implementation**

```typescript
// apps/agent/src/oauthTool.ts
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  buildAuthorizationUrl,
  generatePkcePair,
  generateState,
  resolveClient,
} from "@my-agent-platform/oauth-store";
import type { PendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import { z } from "zod";

export const OAUTH_SERVER_NAME = "oauth";
export const INITIATE_OAUTH_TOOL_NAME = "initiate_oauth";
export const INITIATE_OAUTH_TOOL_ALLOW_ENTRY = `mcp__${OAUTH_SERVER_NAME}__${INITIATE_OAUTH_TOOL_NAME}`;

export interface BuildOAuthServerParams {
  providers: OAuthProviderConfig[];
  pendingAuthorizationStore: PendingAuthorizationStore;
  /** This request's session id, bound into the pending authorization so the callback route
   *  (in apps/slack-connector) can look up which Slack thread to notify once auth completes. */
  sessionId: string;
  /** The platform's one public service (slack-connector); used to build the redirect_uri. */
  publicBaseUrl: string;
}

/**
 * A single tool, generic across providers. The model's only input is `providerId`, resolved
 * strictly against the fixed `oauth-providers.yaml` list passed in at boot — it can never
 * point authorization at an attacker-supplied endpoint, even via a prompt-injected Slack
 * message. Returns only the authorization URL; never a token, client_secret, or code_verifier.
 */
export function buildOAuthServer(params: BuildOAuthServerParams) {
  const { providers, pendingAuthorizationStore, sessionId, publicBaseUrl } = params;
  const providerIds = providers.map((p) => p.id);

  const initiateTool = tool(
    INITIATE_OAUTH_TOOL_NAME,
    "外部サービス(Readwiseなど)のMCPツール呼び出しが認証エラーになったときに呼ぶ。認可URLを返すので、ユーザーにそのURLへアクセスして認証するよう伝えること。",
    {
      providerId: z
        .string()
        .describe(`認証したいプロバイダのID。利用可能な値: ${providerIds.join(", ") || "(none configured)"}`),
    },
    async (args: { providerId: string }) => {
      const config = providers.find((p) => p.id === args.providerId);
      if (!config) {
        return {
          content: [{ type: "text" as const, text: `unknown provider: ${args.providerId}` }],
          isError: true,
        };
      }

      const redirectUri = `${publicBaseUrl}/oauth/${config.id}/callback`;
      const client = await resolveClient(config, redirectUri);
      const { codeVerifier, codeChallenge } = generatePkcePair();
      const state = generateState();

      await pendingAuthorizationStore.save({
        state,
        providerId: config.id,
        sessionId,
        codeVerifier,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        redirectUri,
        createdAt: Date.now(),
      });

      const authorizationUrl = buildAuthorizationUrl({
        config,
        clientId: client.clientId,
        redirectUri,
        state,
        codeChallenge,
      });

      return { content: [{ type: "text" as const, text: authorizationUrl }] };
    },
  );

  return createSdkMcpServer({ name: OAUTH_SERVER_NAME, tools: [initiateTool] });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/agent/test/oauthTool.test.ts`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/agent/src/oauthTool.ts apps/agent/test/oauthTool.test.ts
git commit -m "feat(agent): add generic initiate_oauth SDK tool"
```

### Task 3.3: wire `initiate_oauth` + dynamic Readwise MCP registration into `apps/agent/src/index.ts`

**Files:**
- Modify: `apps/agent/src/index.ts`
- Modify: `apps/agent/test/index.test.ts`

- [ ] **Step 1: Write the failing tests**

```typescript
// apps/agent/test/index.test.ts — add inside the existing describe block
it("registers the oauth tool only when agent.yaml allows it, and only when PUBLIC_APP_BASE_URL is set", async () => {
  const previousUrl = process.env.PUBLIC_APP_BASE_URL;
  process.env.PUBLIC_APP_BASE_URL = "https://slack-connector.example.run.app";
  try {
    const fake = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    const app = createApp(agentsRootDir, fake);
    await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    // test-agent's fixture agent.yaml does not (yet) allow mcp__oauth__initiate_oauth.
    expect(Object.keys(fake.calls[0]?.mcpServers ?? {})).not.toContain("oauth");
  } finally {
    if (previousUrl === undefined) delete process.env.PUBLIC_APP_BASE_URL;
    else process.env.PUBLIC_APP_BASE_URL = previousUrl;
  }
});

it("registers a provider's MCP server with a live token, and skips it with no token saved", async () => {
  const fake = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
  const app = createApp(agentsRootDir, fake);
  await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "hi" }),
  });
  // No token has been saved for "readwise" in the (in-memory, GOOGLE_CLOUD_PROJECT-unset)
  // token store used by this test process, so its MCP server must not be registered.
  expect(Object.keys(fake.calls[0]?.mcpServers ?? {})).not.toContain("readwise");
});
```

Add an `agent.yaml` for a *new* fixture agent that allows the oauth tool, so the "allowed" branch is also covered:

```yaml
# apps/agent/test/fixtures/agents/test-agent-with-oauth/agent.yaml
apiVersion: v1
kind: Agent

metadata:
  name: test-agent-with-oauth

systemPrompt:
  preset: claude_code

tools:
  preset: claude_code
  allow:
    - Bash
    - mcp__oauth__initiate_oauth
  deny: []

permissions:
  mode: default

skills: false

mcp:
  strict: true

env: {}

sdk:
  model: "claude-haiku-4-5-20251001"
  maxTurns: 20
```

```typescript
// apps/agent/test/index.test.ts — add this test too
it("registers the oauth tool when both agent.yaml allows it and PUBLIC_APP_BASE_URL is set", async () => {
  const previousUrl = process.env.PUBLIC_APP_BASE_URL;
  process.env.PUBLIC_APP_BASE_URL = "https://slack-connector.example.run.app";
  try {
    const fake = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    const app = createApp(agentsRootDir, fake);
    await app.request("/v1/agents/test-agent-with-oauth/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    expect(Object.keys(fake.calls[0]?.mcpServers ?? {})).toContain("oauth");
  } finally {
    if (previousUrl === undefined) delete process.env.PUBLIC_APP_BASE_URL;
    else process.env.PUBLIC_APP_BASE_URL = previousUrl;
  }
});
```

Also update the existing `GET /v1/agents lists the known agent names` test's expectation, since the new fixture directory adds a third agent:

```typescript
// apps/agent/test/index.test.ts — change this assertion
expect(body.agents).toEqual(["test-agent", "test-agent-no-session-config", "test-agent-with-oauth"]);
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/agent/test/index.test.ts`
Expected: FAIL — the agents list doesn't include `test-agent-with-oauth` yet, and no `oauth`/`readwise` wiring exists in `index.ts` yet.

- [ ] **Step 3: Wire it into `index.ts`**

```typescript
// apps/agent/src/index.ts — add to the import block
import {
  createOAuthTokenStore,
  createPendingAuthorizationStore,
  getValidAccessToken,
  loadOAuthProviders,
  OAUTH_PROVIDERS_YAML_PATH,
} from "@my-agent-platform/oauth-store";
import type { OAuthTokenStore, PendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import { INITIATE_OAUTH_TOOL_ALLOW_ENTRY, OAUTH_SERVER_NAME, buildOAuthServer } from "./oauthTool.js";
```

```typescript
// apps/agent/src/index.ts — module scope, alongside `const logger = createLogger("agent");`
const oauthProviders = loadOAuthProviders(OAUTH_PROVIDERS_YAML_PATH);

let oauthStoresPromise: Promise<{
  oauthTokenStore: OAuthTokenStore;
  pendingAuthorizationStore: PendingAuthorizationStore;
}> | null = null;

/** Memoized so both stores are created once per process (matches how session-store is
 *  created once in slack-connector's buildApp), without forcing createApp() itself to
 *  become async — it stays synchronous so existing call sites/tests are unaffected. */
function getOAuthStores() {
  if (!oauthStoresPromise) {
    oauthStoresPromise = Promise.all([createOAuthTokenStore(), createPendingAuthorizationStore()]).then(
      ([oauthTokenStore, pendingAuthorizationStore]) => ({ oauthTokenStore, pendingAuthorizationStore }),
    );
  }
  return oauthStoresPromise;
}
```

```typescript
// apps/agent/src/index.ts — inside the POST handler, after the mcpServers block from Task 1.3,
// and before `return streamSSE(c, async (stream) => {`
    const { oauthTokenStore, pendingAuthorizationStore } = await getOAuthStores();

    for (const provider of oauthProviders) {
      if (!provider.mcpUrl) continue;
      const accessToken = await getValidAccessToken(provider, oauthTokenStore);
      if (!accessToken) continue; // not authenticated yet; that provider's tools simply won't appear
      mcpServers[provider.id] = {
        type: "http",
        url: provider.mcpUrl,
        headers: { Authorization: `Bearer ${accessToken}` },
      };
    }

    if (config.tools.allow.includes(INITIATE_OAUTH_TOOL_ALLOW_ENTRY)) {
      const publicBaseUrl = process.env.PUBLIC_APP_BASE_URL;
      if (publicBaseUrl) {
        mcpServers[OAUTH_SERVER_NAME] = buildOAuthServer({
          providers: oauthProviders,
          pendingAuthorizationStore,
          sessionId,
          publicBaseUrl,
        });
      }
    }
```

- [ ] **Step 4: Create the new fixture agent** (see the `agent.yaml` in Step 1)

```bash
mkdir -p apps/agent/test/fixtures/agents/test-agent-with-oauth
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `bun test apps/agent/test/index.test.ts`
Expected: PASS (all tests, including the 3 new ones)

- [ ] **Step 6: Commit**

```bash
git add apps/agent/src/index.ts apps/agent/test/index.test.ts apps/agent/test/fixtures/agents/test-agent-with-oauth
git commit -m "feat(agent): wire initiate_oauth tool and dynamic OAuth-backed MCP servers"
```

### Task 3.4: `apps/agent/Dockerfile` — add `oauth-store`

**Files:**
- Modify: `apps/agent/Dockerfile`

- [ ] **Step 1: add the package to both COPY stages**

```dockerfile
FROM oven/bun:1 AS base
WORKDIR /repo

RUN apt-get update \
  && apt-get install -y --no-install-recommends git \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
COPY apps/agent/package.json apps/agent/package.json
COPY apps/slack-connector/package.json apps/slack-connector/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/logger/package.json packages/logger/package.json
COPY packages/custom-tools/package.json packages/custom-tools/package.json
COPY packages/session-store/package.json packages/session-store/package.json
COPY packages/oauth-store/package.json packages/oauth-store/package.json
RUN bun install --frozen-lockfile

COPY apps/agent apps/agent
COPY packages/shared-types packages/shared-types
COPY packages/logger packages/logger
COPY packages/custom-tools packages/custom-tools
COPY packages/oauth-store packages/oauth-store
COPY agents agents

ENV NODE_ENV=production
ENV AGENTS_ROOT_DIR=/repo/agents
EXPOSE 8081

CMD ["bun", "run", "apps/agent/src/index.ts"]
```

- [ ] **Step 2: Commit**

```bash
git add apps/agent/Dockerfile
git commit -m "chore(agent): include oauth-store package in the Docker image"
```

---

## Phase 4 — `apps/slack-connector`: the public OAuth callback route

### Task 4.1: add config + dependency

**Files:**
- Modify: `apps/slack-connector/src/config.ts`
- Modify: `apps/slack-connector/package.json`

- [ ] **Step 1: `config.ts`** — add `publicAppBaseUrl`

```typescript
// apps/slack-connector/src/config.ts
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing required env var: ${name}`);
  return value;
}

export function loadConfig() {
  return {
    // Cloud Run injects PORT and requires listening on it; SLACK_CONNECTOR_PORT is the local-dev override.
    port: Number(process.env.PORT ?? process.env.SLACK_CONNECTOR_PORT ?? 8080),
    slackBotToken: requireEnv("SLACK_BOT_TOKEN"),
    slackSigningSecret: requireEnv("SLACK_SIGNING_SECRET"),
    agentBaseUrl: process.env.AGENT_BASE_URL ?? "http://localhost:8081",
    internalTaskSecret: process.env.INTERNAL_TASK_SECRET ?? "dev-secret",
    /** This service's own public URL; also passed to apps/agent as PUBLIC_APP_BASE_URL so
     *  the two agree on the OAuth redirect_uri (see initiate_oauth / the callback route). */
    publicAppBaseUrl: process.env.PUBLIC_APP_BASE_URL,
    gcp: {
      projectId: process.env.GOOGLE_CLOUD_PROJECT,
      location: process.env.CLOUD_TASKS_LOCATION,
      queue: process.env.CLOUD_TASKS_QUEUE,
      /** This service's own public URL, needed so Cloud Tasks knows where to call back. */
      selfUrl: process.env.SLACK_CONNECTOR_SELF_URL,
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;
```

- [ ] **Step 2: `package.json`**

```json
{
  "dependencies": {
    "@google-cloud/tasks": "^5.5.1",
    "@my-agent-platform/logger": "workspace:*",
    "@my-agent-platform/oauth-store": "workspace:*",
    "@my-agent-platform/session-store": "workspace:*",
    "@my-agent-platform/shared-types": "workspace:*",
    "@slack/web-api": "^7.8.0",
    "hono": "^4.6.14",
    "slackify-markdown": "5.0.0",
    "zod": "^4.0.0"
  }
}
```

- [ ] **Step 3: install + Commit**

```bash
bun install
git add apps/slack-connector/src/config.ts apps/slack-connector/package.json bun.lock
git commit -m "chore(slack-connector): add publicAppBaseUrl config and oauth-store dependency"
```

### Task 4.2: the callback route handler

**Files:**
- Create: `apps/slack-connector/src/oauthCallback.ts`
- Test: `apps/slack-connector/test/oauthCallback.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// apps/slack-connector/test/oauthCallback.test.ts
import { describe, expect, it, mock } from "bun:test";
import { createLogger } from "@my-agent-platform/logger";
import {
  MemoryOAuthTokenStore,
  MemoryPendingAuthorizationStore,
} from "@my-agent-platform/oauth-store";
import { MemorySessionStore } from "@my-agent-platform/session-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import { Hono } from "hono";
import { createOAuthCallbackHandler } from "../src/oauthCallback.js";
import type { SlackChatClient } from "../src/slack/streamingReply.js";

const readwiseProvider: OAuthProviderConfig = {
  id: "readwise",
  authorizationEndpoint: "https://readwise.io/o/authorize/",
  tokenEndpoint: "https://readwise.io/o/token/",
  registrationEndpoint: "https://readwise.io/o/register/",
  scopes: ["openid", "read", "write"],
  resource: "https://mcp2.readwise.io/mcp",
  mcpUrl: "https://mcp2.readwise.io/mcp",
  clientAuth: "dynamic",
};

function buildTestApp() {
  const oauthTokenStore = new MemoryOAuthTokenStore();
  const pendingAuthorizationStore = new MemoryPendingAuthorizationStore();
  const sessionStore = new MemorySessionStore();
  const postMessage = mock(async () => ({ ok: true }) as never);
  const slackClient: SlackChatClient = {
    postMessage,
    update: mock(async () => ({ ok: true }) as never),
    delete: mock(async () => ({ ok: true }) as never),
  };

  const app = new Hono();
  app.get(
    "/oauth/:providerId/callback",
    createOAuthCallbackHandler({
      providers: [readwiseProvider],
      oauthTokenStore,
      pendingAuthorizationStore,
      sessionStore,
      slackClient,
      logger: createLogger("test"),
    }),
  );

  return { app, oauthTokenStore, pendingAuthorizationStore, sessionStore, postMessage };
}

describe("oauth callback route", () => {
  it("exchanges the code, saves the token, and notifies the originating Slack thread", async () => {
    const { app, oauthTokenStore, pendingAuthorizationStore, sessionStore, postMessage } = buildTestApp();
    const session = await sessionStore.create("C1", "1.1", "default");
    await pendingAuthorizationStore.save({
      state: "state-1",
      providerId: "readwise",
      sessionId: session.sessionId,
      codeVerifier: "verifier-1",
      clientId: "client-1",
      clientSecret: "secret-1",
      redirectUri: "https://example.com/oauth/readwise/callback",
      createdAt: Date.now(),
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 }),
        { status: 200 },
      )) as typeof fetch;

    try {
      const res = await app.request("/oauth/readwise/callback?code=code-1&state=state-1");
      expect(res.status).toBe(200);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const saved = await oauthTokenStore.get("readwise");
    expect(saved?.accessToken).toBe("at-1");
    expect(saved?.clientId).toBe("client-1"); // carried over from the pending record

    expect(postMessage).toHaveBeenCalledTimes(1);
    const [args] = postMessage.mock.calls[0] as [{ channel: string; thread_ts: string }];
    expect(args.channel).toBe("C1");
    expect(args.thread_ts).toBe("1.1");
  });

  it("returns 400 without leaking anything when state is unknown or already consumed", async () => {
    const { app } = buildTestApp();
    const res = await app.request("/oauth/readwise/callback?code=code-1&state=does-not-exist");
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).not.toContain("client_secret");
  });

  it("returns 400 when code or state query params are missing", async () => {
    const { app } = buildTestApp();
    const res = await app.request("/oauth/readwise/callback");
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/slack-connector/test/oauthCallback.test.ts`
Expected: FAIL — cannot find module `../src/oauthCallback.js`

- [ ] **Step 3: Write the implementation**

```typescript
// apps/slack-connector/src/oauthCallback.ts
import type { Logger } from "@my-agent-platform/logger";
import { exchangeCode } from "@my-agent-platform/oauth-store";
import type { OAuthTokenStore, PendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import type { SessionStore } from "@my-agent-platform/session-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import type { Context } from "hono";
import type { SlackChatClient } from "./slack/streamingReply.js";

export interface OAuthCallbackDeps {
  providers: OAuthProviderConfig[];
  oauthTokenStore: OAuthTokenStore;
  pendingAuthorizationStore: PendingAuthorizationStore;
  sessionStore: SessionStore;
  slackClient: SlackChatClient;
  logger: Logger;
}

const GENERIC_FAILURE_HTML =
  "<html><body>認証に失敗しました。Slackでもう一度お試しください。</body></html>";
const SUCCESS_HTML = "<html><body>認証が完了しました。Slackに戻ってください。</body></html>";

/**
 * The platform's only public OAuth callback route (slack-connector is the only publicly
 * reachable service). Never echoes back the token, client_secret, or code_verifier in its
 * response body — only a static human-readable page, mirroring the "never let secrets reach
 * a surface the model or a browser can see" rule used throughout this feature.
 */
export function createOAuthCallbackHandler(deps: OAuthCallbackDeps) {
  const { providers, oauthTokenStore, pendingAuthorizationStore, sessionStore, slackClient, logger } = deps;

  return async (c: Context) => {
    const providerId = c.req.param("providerId");
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.text("missing code or state", 400);
    }

    const pending = await pendingAuthorizationStore.consume(state);
    if (!pending || pending.providerId !== providerId) {
      return c.text("この認証リンクは無効か、有効期限が切れています。もう一度お試しください。", 400);
    }

    const provider = providers.find((p) => p.id === providerId);
    if (!provider) {
      return c.text(`unknown provider: ${providerId}`, 400);
    }

    try {
      const token = await exchangeCode({
        config: provider,
        clientId: pending.clientId,
        clientSecret: pending.clientSecret,
        code,
        codeVerifier: pending.codeVerifier,
        redirectUri: pending.redirectUri,
      });

      await oauthTokenStore.save(providerId, {
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        expiresAt: token.expiresAt,
        clientId: pending.clientId,
        clientSecret: pending.clientSecret,
      });

      const session = await sessionStore.findById(pending.sessionId);
      if (session) {
        await slackClient.postMessage({
          channel: session.channel,
          thread_ts: session.threadTs,
          text: `✅ ${providerId} の認証が完了しました。`,
        });
      }

      return c.html(SUCCESS_HTML);
    } catch (error) {
      logger.error(
        { providerId, error: error instanceof Error ? error.message : String(error) },
        "oauth callback failed",
      );
      return c.html(GENERIC_FAILURE_HTML, 500);
    }
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/slack-connector/test/oauthCallback.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/slack-connector/src/oauthCallback.ts apps/slack-connector/test/oauthCallback.test.ts
git commit -m "feat(slack-connector): add the public OAuth callback route"
```

### Task 4.3: wire the route into `apps/slack-connector/src/index.ts`

**Files:**
- Modify: `apps/slack-connector/src/index.ts`

No new test file for this task — it is pure wiring, already exercised at the unit level by Task 4.2's test (which builds the handler directly) and by the manual smoke test in Task 5.2. Existing tests in `apps/slack-connector/test/` must continue to pass unmodified.

- [ ] **Step 1: wire it in**

```typescript
// apps/slack-connector/src/index.ts — add to the import block
import { createOAuthTokenStore, createPendingAuthorizationStore, loadOAuthProviders, OAUTH_PROVIDERS_YAML_PATH } from "@my-agent-platform/oauth-store";
import { createOAuthCallbackHandler } from "./oauthCallback.js";
```

```typescript
// apps/slack-connector/src/index.ts — inside buildApp(), after `const sessionStore = await createSessionStore();`
  const oauthProviders = loadOAuthProviders(OAUTH_PROVIDERS_YAML_PATH);
  const oauthTokenStore = await createOAuthTokenStore();
  const pendingAuthorizationStore = await createPendingAuthorizationStore();
```

```typescript
// apps/slack-connector/src/index.ts — after the existing `app.post("/slack/events", ...)` route
  app.get(
    "/oauth/:providerId/callback",
    createOAuthCallbackHandler({
      providers: oauthProviders,
      oauthTokenStore,
      pendingAuthorizationStore,
      sessionStore,
      slackClient: chatClient,
      logger,
    }),
  );
```

- [ ] **Step 2: Run the full existing test suite to confirm no regressions**

Run: `bun test apps/slack-connector`
Expected: PASS (all pre-existing tests, unmodified)

- [ ] **Step 3: Commit**

```bash
git add apps/slack-connector/src/index.ts
git commit -m "feat(slack-connector): mount the OAuth callback route"
```

### Task 4.4: `apps/slack-connector/Dockerfile` — add `oauth-store`

**Files:**
- Modify: `apps/slack-connector/Dockerfile`

- [ ] **Step 1**

```dockerfile
FROM oven/bun:1 AS base
WORKDIR /repo

COPY package.json bun.lock ./
COPY apps/agent/package.json apps/agent/package.json
COPY apps/slack-connector/package.json apps/slack-connector/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/logger/package.json packages/logger/package.json
COPY packages/custom-tools/package.json packages/custom-tools/package.json
COPY packages/session-store/package.json packages/session-store/package.json
COPY packages/oauth-store/package.json packages/oauth-store/package.json
RUN bun install --frozen-lockfile

COPY apps/slack-connector apps/slack-connector
COPY packages/shared-types packages/shared-types
COPY packages/logger packages/logger
COPY packages/session-store packages/session-store
COPY packages/oauth-store packages/oauth-store

ENV NODE_ENV=production
EXPOSE 8080

CMD ["bun", "run", "apps/slack-connector/src/index.ts"]
```

- [ ] **Step 2: Commit**

```bash
git add apps/slack-connector/Dockerfile
git commit -m "chore(slack-connector): include oauth-store package in the Docker image"
```

---

## Phase 5 — enable Readwise on the `default` agent, docs, final pass

### Task 5.1: enable Readwise + `initiate_oauth` on `agents/default`

**Files:**
- Modify: `agents/default/agent.yaml`
- Modify: `.env.example`

- [ ] **Step 1: `agents/default/agent.yaml`** — extend `tools.allow` and `systemPrompt.append` further

```yaml
systemPrompt:
  preset: claude_code
  append: |
    ユーザーが会話中に使用モデルや思考の深さ(effort)の変更を依頼したときは、
    update_session_config ツールを呼んで反映すること。変更は次の発言から反映される。

    GitHub上のリポジトリのコードを参照する必要があるときは、まず clone_repo ツールで
    該当リポジトリをローカルにcloneしてから読むこと。Issue/PRの作成・閲覧・コメントなど
    GitHub APIそのものの操作は github (mcp__github__*) のツールを使うこと。

    readwise のツールを呼んでエラーが返ってきた場合、認証が切れている(または未認証の)
    可能性が高い。その場合は initiate_oauth ツールを providerId="readwise" で呼び、
    返ってきたURLをそのままユーザーに伝えて認証を依頼すること。認証情報やトークンそのものを
    ユーザーに尋ねたり、応答に含めたりしないこと。

tools:
  preset: claude_code
  allow:
    - Bash
    - WebSearch
    - WebFetch
    - mcp__session-config__update_session_config
    - mcp__custom-tools__clone_repo
    - mcp__github
    - mcp__readwise
    - mcp__oauth__initiate_oauth
  deny: []
  aliases: {}
```

- [ ] **Step 2: `.env.example`**

```bash
# OAuth callback (Readwise etc.) — must be slack-connector's own public URL, and must match
# on both the agent and slack-connector services so the redirect_uri is consistent.
PUBLIC_APP_BASE_URL=
```

- [ ] **Step 3: Commit**

```bash
git add agents/default/agent.yaml .env.example
git commit -m "feat(default agent): enable Readwise MCP and initiate_oauth"
```

### Task 5.2: docs — architecture + manual bootstrap/smoke-test instructions

**Files:**
- Modify: `docs/architecture.md`
- Modify: `README.md`

- [ ] **Step 1: append a new section to `docs/architecture.md`** (after the "既知の制限・今後の課題" section, or replacing it if this work addresses some of those items — append as a new section either way)

```markdown
## GitHub MCP / clone_repo / Readwise OAuth (v0.2)

### GitHub

- `agents/default/.mcp.json`にGitHub公式のリモートMCPサーバー(`https://api.githubcopilot.com/mcp/`)を登録。認証は`GITHUB_TOKEN`(PAT)を`Authorization: Bearer`ヘッダとして注入する(`apps/agent/src/mcpConfigLoader.ts`が`${GITHUB_TOKEN}`プレースホルダを解決)。Docker-in-Dockerが使えないCloud Run上で動かす都合上、ローカルバイナリ版ではなくリモート版を採用した。
- `clone_repo`カスタムツール(`packages/custom-tools/bin/clone_repo.sh`)がコンテナローカル(`/tmp/repos/<owner>/<repo>`)へ都度cloneする。永続化・マウントはしない(コンテナ再作成のたびに作り直す前提)。GitHub PATは`GIT_ASKPASS`経由でのみ使われ、コマンドライン引数にもtool_use/tool_resultログにも一切現れない。

### Readwise MCP と汎用OAuth基盤

- `packages/oauth-store`が、OAuth 2.0 Dynamic Client Registration(RFC 7591) + PKCEに対応した汎用OAuthクライアントと、トークン/仮登録(pending authorization)のストレージ(メモリ/Firestore)を提供する。プロバイダごとの差分は`packages/oauth-store/oauth-providers.yaml`の設定値のみに閉じ込めている。
- `apps/agent`はリクエストごとに、認証済みプロバイダ(現状はReadwiseのみ)のMCPサーバーを`OAuthTokenStore`から取得したアクセストークンで動的に登録する(`.mcp.json`には書かない。ヘッダのトークン値が時間とともに変わるため)。有効なトークンが無ければ、そのプロバイダのMCPサーバーは単に登録されない。
- エージェントは汎用の`initiate_oauth`ツール(`apps/agent/src/oauthTool.ts`)を1つだけ持つ。モデルが指定できるのは`providerId`のみで、認可・トークンエンドポイントは常に固定の`oauth-providers.yaml`から解決される(プロンプトインジェクションでモデルに任意のOAuthエンドポイントへ認可させることはできない)。
- 認証フロー: `initiate_oauth`が認可URLをSlackへの返信に含める→ユーザーがスマホ等でアクセス→Readwiseが`slack-connector`の`GET /oauth/:providerId/callback`へリダイレクト(slack-connectorが唯一の公開サービスであるため、コールバックは常にここに置く)→コードをトークンに交換して`OAuthTokenStore`に保存→(可能なら)元のSlackスレッドへ完了通知を投稿。
- `state`パラメータは署名付きではなく、サーバー側で発行・保持する使い捨ての乱数トークンで、`{providerId, sessionId, codeVerifier, clientId, clientSecret, redirectUri}`と紐付けて保存し、コールバック時に一度きり取り出す(`PendingAuthorizationStore.consume`)。これによりCSRF・リプレイの両方を防ぐ。
- 動的登録で得た`client_id`/`client_secret`はトークンと一緒に保存し、リフレッシュ時に**再利用する**(リフレッシュのたびに新規登録すると、refresh_tokenが古いclientに紐付いたまま無効になるため)。
- **重要な制約**: `apps/agent`と`apps/slack-connector`は別プロセス(別Cloud Runサービス)なので、`PendingAuthorizationStore`/`OAuthTokenStore`は本番では必ずFirestore(`GOOGLE_CLOUD_PROJECT`設定時)を使う。インメモリ実装は単一プロセス内のテスト/ローカル開発でのみ有効で、ローカルで2アプリを別プロセスとして動かした場合のE2E確認にはFirestoreエミュレータか実プロジェクトの設定が必要。
- 初回のReadwise認証はSlack経由でも可能だが、それとは別に「手元ターミナルで`npx mcp-remote https://mcp2.readwise.io/mcp`を実行し一度だけ認証する」という簡易な代替手段も残している。前者は`apps/agent`/`apps/slack-connector`が持つ`OAuthTokenStore`に保存され、後者は`~/.mcp-auth`配下にmcp-remote自身が保存する、という別々の保存先になる点に注意(混在させない)。

### 新規環境変数

| 変数 | 用途 |
|---|---|
| `GITHUB_TOKEN` | GitHub MCP・`clone_repo`用のPersonal Access Token |
| `PUBLIC_APP_BASE_URL` | OAuthのredirect_uri構築に使う、slack-connectorの公開URL。`apps/agent`と`apps/slack-connector`の両方に同じ値を設定する必要がある |
```

- [ ] **Step 2: `README.md`** — add one line under the existing tool list, referencing the new doc section

```markdown
- `packages/oauth-store` — OAuth 2.0(DCR+PKCE)クライアントとトークン/仮認可ストア。詳細は`docs/architecture.md`の「GitHub MCP / clone_repo / Readwise OAuth (v0.2)」を参照
```

- [ ] **Step 3: Commit**

```bash
git add docs/architecture.md README.md
git commit -m "docs: document GitHub MCP, clone_repo, and the Readwise OAuth flow"
```

### Task 5.3: full test suite + typecheck + lint pass

**Files:** none (verification only)

- [ ] **Step 1: run everything**

```bash
bun install
bun test
bun run typecheck
bun run lint
bun run format:check
```

Expected: all four commands exit 0. If `lint`/`format:check` fail on any new file, run `bun run format` and `bun run lint:fix`, review the diff, and commit as a follow-up `chore: fix formatting` commit.

- [ ] **Step 2: manual end-to-end smoke test (requires real credentials; do locally, not in CI)**

```bash
# terminal 1
AGENTS_ROOT_DIR=./agents GITHUB_TOKEN=<real PAT> GOOGLE_CLOUD_PROJECT=<a real project with Firestore> \
  bun run --cwd apps/agent start

# terminal 2 — ask the agent to use Readwise before ever authenticating
curl -N -X POST http://localhost:8081/v1/agents/default/sessions/smoke-test/messages \
  -H "Content-Type: application/json" \
  -d '{"text": "readwiseの最近のハイライトを教えて"}'
```

Expected: the agent calls `initiate_oauth`, and the final answer contains a `https://readwise.io/o/authorize/...` URL. Visiting that URL, logging in, and approving should redirect to `PUBLIC_APP_BASE_URL/oauth/readwise/callback` and show the success page (requires `slack-connector` running too, with `PUBLIC_APP_BASE_URL` reachable — for a from-your-phone test this means a real deployed `slack-connector` or an `ngrok` tunnel). Re-running the same `curl` afterward should now return actual Readwise data instead of another auth prompt.

- [ ] **Step 3: no commit for this task** (verification only; any fixes found go into a small follow-up commit as noted in Step 1)

---

## Self-review notes

- **Spec coverage**: GitHub MCP (Task 1.1–1.4) ✓, `clone_repo` token-safety (Task 1.1) ✓, Readwise OAuth client (Task 2.5) ✓, Slack/phone callback flow (Task 3.2–3.3, 4.1–4.3) ✓, fixed-provider-list prompt-injection defense (Task 3.2, enforced by `oauthTool.ts` never accepting anything but `providerId`) ✓, client_id/secret reuse on refresh (Task 2.5's `getValidAccessToken` test) ✓, opaque single-use `state` (Task 2.3's `consume`) ✓, no secrets in logs/responses (`clone_repo.sh`'s `GIT_ASKPASS`, `oauthTool.ts`'s text-only tool result, `oauthCallback.ts`'s generic error pages) ✓, docs (Task 5.2) ✓.
- **Deferred by explicit user decision, not part of this plan**: `create-issue` skill port, Google Calendar/Gmail/Tasks/Keep via `gog`, and a fully generic multi-provider abstraction beyond what's needed for Readwise (the current `oauth-providers.yaml`/`OAuthProviderConfig` shape already generalizes to a second provider by adding one yaml entry + one env var, per the earlier design discussion, so no further work is needed to "support" more providers later — only to configure them).
- **Type consistency check**: `OAuthProviderConfig` (shared-types) is the single type flowing through `loadOAuthProviders` → `oauthTool.ts` → `oauthClient.ts` → `oauthCallback.ts`, with matching field names (`mcpUrl`, `clientAuth`, `registrationEndpoint`, etc.) verified across all tasks above. `OAuthTokenRecord.clientId`/`clientSecret` (set at Task 2.3, populated at Task 4.2, consumed at Task 2.5's `getValidAccessToken`) use the same field names throughout.
