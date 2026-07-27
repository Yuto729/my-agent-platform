import { resolve } from "node:path";
import { createLogger, logThinking, logToolCall, logToolResult } from "@my-agent-platform/logger";
import {
  OAUTH_PROVIDERS_YAML_PATH,
  createOAuthTokenStore,
  createPendingAuthorizationStore,
  getValidAccessToken,
  loadOAuthProviders,
} from "@my-agent-platform/oauth-store";
import type { OAuthTokenStore, PendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import { type AgentEvent, sendMessageRequestSchema } from "@my-agent-platform/shared-types";
import { Hono } from "hono";
import type { SSEStreamingApi } from "hono/streaming";
import { streamSSE } from "hono/streaming";
import { listAgentNames, loadAgentConfig, toSdkQueryOptions } from "./configLoader.js";
import { buildAgentCustomToolsServer } from "./customTools.js";
import { loadMcpConfig } from "./mcpConfigLoader.js";
import {
  INITIATE_OAUTH_TOOL_ALLOW_ENTRY,
  OAUTH_SERVER_NAME,
  buildOAuthServer,
} from "./oauthTool.js";
import { ClaudeSdkClient } from "./sdkClient.js";
import type { AgentSdkClient } from "./sdkClient.js";
import { SESSION_CONFIG_TOOL_ALLOW_ENTRY, buildSessionConfigServer } from "./sessionConfigTool.js";

const logger = createLogger("agent");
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
    oauthStoresPromise = Promise.all([
      createOAuthTokenStore(),
      createPendingAuthorizationStore(),
    ]).then(([oauthTokenStore, pendingAuthorizationStore]) => ({
      oauthTokenStore,
      pendingAuthorizationStore,
    }));
  }
  return oauthStoresPromise;
}

/** `agentsRootDir` is the `agents/` directory containing one subdirectory per agent (e.g. `agents/default/`). */
export function createApp(
  agentsRootDir: string,
  sdkClient: AgentSdkClient = new ClaudeSdkClient(),
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
) {
  const app = new Hono();

  app.get("/healthz", (c) => c.text("ok"));

  app.get("/v1/agents", (c) => c.json({ agents: listAgentNames(agentsRootDir) }));

  app.post("/v1/agents/:agentName/sessions/:sessionId/messages", async (c) => {
    const agentName = c.req.param("agentName");
    const sessionId = c.req.param("sessionId");

    if (!listAgentNames(agentsRootDir).includes(agentName)) {
      return c.json({ error: `unknown agent: ${agentName}` }, 404);
    }

    const parsed = sendMessageRequestSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }
    const body = parsed.data;

    const agentDir = resolve(agentsRootDir, agentName);
    const config = loadAgentConfig(agentDir);
    const customToolsServer = buildAgentCustomToolsServer(config, logger, sessionId);
    const sdkOptions = toSdkQueryOptions(config, agentDir);

    const mcpServers: Record<string, unknown> = {
      "custom-tools": customToolsServer,
      ...loadMcpConfig(agentDir),
    };
    // Only registered when explicitly allowed, same policy as any other tool.
    if (config.tools.allow.includes(SESSION_CONFIG_TOOL_ALLOW_ENTRY)) {
      mcpServers["session-config"] = buildSessionConfigServer();
    }

    const { oauthTokenStore, pendingAuthorizationStore } = await getOAuthStores();

    const unauthenticatedProviders: typeof oauthProviders = [];
    for (const provider of oauthProviders) {
      if (!provider.mcpUrl) continue;
      const accessToken = await getValidAccessToken(provider, oauthTokenStore);
      if (!accessToken) {
        // Not authenticated yet: its real MCP tools won't appear this turn, but it's still
        // listed to initiate_oauth below so the model knows it exists and how to unlock it.
        unauthenticatedProviders.push(provider);
        continue;
      }
      mcpServers[provider.id] = {
        type: "http",
        url: provider.mcpUrl,
        headers: { Authorization: `Bearer ${accessToken}` },
      };
    }

    // Only offered when there's actually something to authenticate — an already-authenticated
    // provider has no business being listed as "needs auth" in the tool description.
    if (
      config.tools.allow.includes(INITIATE_OAUTH_TOOL_ALLOW_ENTRY) &&
      unauthenticatedProviders.length > 0
    ) {
      const publicBaseUrl = process.env.PUBLIC_APP_BASE_URL;
      if (publicBaseUrl) {
        mcpServers[OAUTH_SERVER_NAME] = buildOAuthServer({
          providers: unauthenticatedProviders,
          pendingAuthorizationStore,
          sessionId,
          publicBaseUrl,
        });
      }
    }

    return streamSSE(c, async (stream) => {
      const iterator = sdkClient
        .run({
          text: body.text,
          resume: body.resume,
          model: body.model,
          effort: body.effort,
          mcpServers,
          options: sdkOptions,
        })
        [Symbol.asyncIterator]();

      try {
        while (true) {
          // Long-running tool calls (e.g. WebFetch) can go tens of seconds with no
          // output; without a heartbeat, Bun's idle timeout kills the connection
          // mid-stream. Racing next() against a timer lets us emit keep-alives
          // without capping how long a single turn is allowed to take.
          const next = await raceWithHeartbeat(iterator.next(), stream, heartbeatIntervalMs);
          if (next.done) break;
          logAgentEvent(sessionId, next.value);
          await stream.writeSSE({ event: next.value.type, data: JSON.stringify(next.value) });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error({ agentName, sessionId, error: message }, "agent run failed");
        await stream.writeSSE({ event: "error", data: JSON.stringify({ type: "error", message }) });
      }
    });
  });

  return app;
}

const HEARTBEAT_INTERVAL_MS = 15_000;

/** Awaits `promise`, sending an SSE heartbeat comment every `intervalMs` while it's still pending. */
async function raceWithHeartbeat<T>(
  promise: Promise<T>,
  stream: SSEStreamingApi,
  intervalMs = HEARTBEAT_INTERVAL_MS,
): Promise<T> {
  let settled = false;
  promise.finally(() => {
    settled = true;
  });

  while (!settled) {
    const winner = await Promise.race([
      promise.then((value) => ({ kind: "value" as const, value })),
      new Promise<{ kind: "timeout" }>((resolve) =>
        setTimeout(() => resolve({ kind: "timeout" }), intervalMs),
      ),
    ]);
    if (winner.kind === "value") return winner.value;
    await stream.writeSSE({ event: "heartbeat", data: "{}" });
  }

  return promise;
}

function logAgentEvent(sessionId: string, event: AgentEvent): void {
  // tool_use / tool_result / thinking are always logged (never sampled) — see packages/logger.
  if (event.type === "tool_call") logToolCall(logger, sessionId, event.toolName, event.input);
  if (event.type === "tool_result") {
    logToolResult(logger, sessionId, event.toolName, event.output, event.isError);
  }
  if (event.type === "thinking") logThinking(logger, sessionId, event.text);
}

if (import.meta.main) {
  const agentsRootDir = process.env.AGENTS_ROOT_DIR ?? "../../agents";
  // Cloud Run injects PORT and requires listening on it; AGENT_PORT is the local-dev override.
  const port = Number(process.env.PORT ?? process.env.AGENT_PORT ?? 8081);
  const app = createApp(agentsRootDir);
  // 255s is Bun's max; the heartbeat above is what actually protects long tool calls.
  Bun.serve({ port, fetch: app.fetch, idleTimeout: 255 });
  logger.info({ port, agentsRootDir }, "agent listening");
}
